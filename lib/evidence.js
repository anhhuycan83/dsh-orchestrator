/**
 * Objective evidence for the reviewer: git state before and after one
 * execution round, the diff of that round, and optional test output.
 *
 * Evidence is what separates this loop from self-review: the reviewer scores
 * the workspace, not the executor's claims about it.
 * @module dsh-orchestrator/evidence
 */
import { spawn } from 'node:child_process'

const GIT_TIMEOUT_MS = 30000
const MAX_CAPTURE_BYTES = 4 * 1024 * 1024

/**
 * Run one command and capture its output.
 * @param command - executable name.
 * @param args - argument vector.
 * @param options - working directory, timeout, and cancellation.
 * @returns exit code, stdout, stderr, and whether the timeout killed it.
 */
export function runCapture(command, args, options = {}) {
  const { cwd, timeoutMs = GIT_TIMEOUT_MS, signal, maxBytes = MAX_CAPTURE_BYTES, shell = false } = options
  return new Promise((resolve) => {
    let child
    try {
      child = spawn(command, args, { cwd, windowsHide: true, shell })
    } catch (error) {
      resolve({ ok: false, exitCode: null, stdout: '', stderr: String(error), timedOut: false })
      return
    }
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let killedBySignal = false
    const append = (target, chunk) => (target.length >= maxBytes ? target : target + chunk)
    child.stdout?.setEncoding?.('utf8')
    child.stderr?.setEncoding?.('utf8')
    child.stdout?.on('data', (chunk) => { stdout = append(stdout, chunk) })
    child.stderr?.on('data', (chunk) => { stderr = append(stderr, chunk) })
    const timer = setTimeout(() => {
      timedOut = true
      child.kill()
    }, timeoutMs)
    const onAbort = () => {
      killedBySignal = true
      child.kill()
    }
    signal?.addEventListener?.('abort', onAbort, { once: true })
    const settle = (exitCode, failure) => {
      clearTimeout(timer)
      signal?.removeEventListener?.('abort', onAbort)
      resolve({
        ok: failure === undefined && exitCode === 0,
        exitCode,
        stdout,
        stderr: failure ?? stderr,
        timedOut,
        aborted: killedBySignal,
      })
    }
    child.on('error', (error) => settle(null, String(error?.message ?? error)))
    child.on('close', (code) => settle(code ?? null, undefined))
  })
}

/**
 * Snapshot the workspace identity used to prove one round's changes.
 * @param cwd - absolute working directory.
 * @param signal - caller cancellation.
 * @returns repository status, HEAD, and porcelain listing.
 */
export async function captureBaseline(cwd, signal) {
  const inside = await runCapture('git', ['rev-parse', '--is-inside-work-tree'], { cwd, signal })
  if (!inside.ok || inside.stdout.trim() !== 'true') {
    return { repo: false, head: null, porcelain: [], clean: null, error: inside.stderr.trim() || undefined }
  }
  const [head, porcelain] = await Promise.all([
    runCapture('git', ['rev-parse', 'HEAD'], { cwd, signal }),
    runCapture('git', ['status', '--porcelain=v1', '--untracked-files=normal'], { cwd, signal }),
  ])
  return {
    repo: true,
    head: head.ok ? head.stdout.trim() : null,
    porcelain: porcelainLines(porcelain.stdout),
    clean: porcelain.ok ? porcelain.stdout.trim().length === 0 : null,
  }
}

/**
 * Cut the middle out of an oversized block, keeping both ends readable.
 * @param text - source text.
 * @param max - character budget.
 * @returns the text, or a head/tail excerpt with an explicit marker.
 */
export function cutMiddle(text, max) {
  if (typeof text !== 'string') return ''
  if (!Number.isFinite(max) || max <= 0) return ''
  if (text.length <= max) return text
  const headBudget = Math.floor(max * 0.7)
  const tailBudget = max - headBudget
  const head = text.slice(0, headBudget)
  const tail = tailBudget > 0 ? text.slice(text.length - tailBudget) : ''
  const omitted = text.length - head.length - tail.length
  return `${head}\n… [${omitted} characters omitted by dsh-orchestrator] …\n${tail}`
}

/**
 * Collect the round's evidence.
 * @param options - cwd, the pre-round baseline, policy, and cancellation.
 * @returns git facts, the round diff, changed files, and optional test output.
 */
export async function collectEvidence(options) {
  const { cwd, baseline, config, signal } = options
  const evidence = {
    repo: Boolean(baseline?.repo),
    baseline,
    porcelain: [],
    changedFiles: [],
    diffStat: '',
    diff: '',
    diffTruncated: false,
    test: null,
    warnings: [],
  }
  if (!evidence.repo) {
    evidence.warnings.push('workspace is not a git repository; the reviewer sees no diff')
    return evidence
  }

  const [status, stat, files] = await Promise.all([
    runCapture('git', ['status', '--porcelain=v1', '--untracked-files=normal'], { cwd, signal }),
    runCapture('git', ['diff', '--stat', 'HEAD'], { cwd, signal }),
    runCapture('git', ['diff', '--name-only', 'HEAD'], { cwd, signal }),
  ])
  evidence.porcelain = porcelainLines(status.stdout)
  evidence.diffStat = stat.stdout.trim()
  evidence.changedFiles = files.stdout.split('\n').map((line) => line.trim()).filter(Boolean)

  if (config.evidence.collectDiff) {
    const diff = await runCapture('git', ['diff', 'HEAD'], { cwd, signal })
    const source = diff.ok ? diff.stdout : diff.stderr
    evidence.diffTruncated = source.length > config.evidence.maxDiffChars
    evidence.diff = cutMiddle(source, config.evidence.maxDiffChars)
  }

  if (config.evidence.runTests && config.evidence.testCommand.trim().length > 0) {
    const started = Date.now()
    const result = await runCapture(config.evidence.testCommand, [], {
      cwd,
      signal,
      timeoutMs: config.evidence.testTimeoutMs,
      // A test command is a shell line by nature: it carries its own arguments.
      shell: true,
    })
    evidence.test = {
      command: config.evidence.testCommand,
      exitCode: result.exitCode,
      timedOut: result.timedOut,
      durationMs: Date.now() - started,
      output: cutMiddle(`${result.stdout}\n${result.stderr}`.trim(), Math.floor(config.evidence.maxDiffChars / 2)),
    }
    if (result.timedOut) evidence.warnings.push(`test command timed out after ${config.evidence.testTimeoutMs} ms`)
  }

  return evidence
}

function porcelainLines(stdout) {
  return String(stdout ?? '')
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line.length > 0)
}

/**
 * Detect whether a read-only role mutated the workspace.
 * @param baseline - pre-round baseline.
 * @param current - post-round status lines.
 * @returns whether the tree changed under a role that must not write.
 */
export function mutationDetected(baseline, current) {
  if (!baseline?.repo) return false
  const before = new Set(baseline.porcelain ?? [])
  const after = new Set(current ?? [])
  if (before.size !== after.size) return true
  for (const line of after) if (!before.has(line)) return true
  return false
}
