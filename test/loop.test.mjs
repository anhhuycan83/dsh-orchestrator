import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { normalizeConfig } from '../lib/config.js'
import { runOrchestration } from '../lib/loop.js'

const PLAN = {
  goal: 'make the check pass',
  steps: [{ id: 1, title: 'fix it', action: 'edit src/a.ts', acceptance: 'the test passes' }],
  expected: [{ check: 'the test passes', how: 'pnpm test' }],
  constraints: ['no api changes'],
  test_plan: ['pnpm test'],
}

const scoresOf = (value) => ({
  correctness: value,
  codeQuality: value,
  security: value,
  performance: value,
  maintainability: value,
})

function fakeCtx() {
  return {
    llm: {
      listProviders: () => [{ id: 'openai-codex' }, { id: 'commandcode' }],
      listModels: async (provider) => [{ id: provider === 'openai-codex' ? 'gpt-5-codex' : 'claude-opus-5' }],
    },
  }
}

function evidenceOf() {
  return {
    repo: true,
    baseline: { repo: true, head: 'abc123', porcelain: [] },
    porcelain: [' M src/a.ts'],
    changedFiles: ['src/a.ts'],
    diffStat: ' src/a.ts | 2 +-',
    diff: 'diff --git a/src/a.ts b/src/a.ts',
    diffTruncated: false,
    test: { command: 'pnpm test', exitCode: 0, timedOut: false, output: 'ok' },
    warnings: [],
  }
}

async function makeCwd() {
  return mkdtemp(join(tmpdir(), 'dsh-orchestrator-test-'))
}

/**
 * A baseline reader whose first read is the clean pre-run tree and whose later
 * reads show the round's edit, so the read-only mutation guard sees no change
 * caused by the planner or the reviewer.
 */
function baselineSequence(changed = [' M src/a.ts']) {
  let reads = 0
  return async () => {
    reads += 1
    return { repo: true, head: 'abc123', porcelain: reads === 1 ? [] : changed }
  }
}

function scriptedSpawn(script) {
  const calls = []
  return {
    calls,
    spawn: async (ctx, options) => {
      calls.push({ preset: options.preset, provider: options.provider, model: options.model, label: options.label })
      return script(options, calls.length)
    },
  }
}

test('passes on the second round when the reviewer score clears the gate', async () => {
  const cwd = await makeCwd()
  const { spawn, calls } = scriptedSpawn((options, index) => {
    if (options.outputSchema === undefined) {
      return { stopReason: 'completed', text: 'SUMMARY: did the work', structured: undefined }
    }
    if (!options.label.includes('reviewer')) {
      return { stopReason: 'completed', text: 'plan', structured: PLAN }
    }
    const value = index <= 3 ? 52 : 86
    return {
      stopReason: 'completed',
      text: 'review',
      structured: { scores: scoresOf(value), criticalIssues: [], feedback: ['tighten error handling'], nextActions: ['add a guard'] },
    }
  })

  const result = await runOrchestration({
    ctx: fakeCtx(),
    config: normalizeConfig({ artifactsDir: '.runs' }),
    agent: {},
    cwd,
    signal: new AbortController().signal,
    task: 'make the check pass',
    deps: {
      spawnRole: spawn,
      captureBaseline: baselineSequence(),
      collectEvidence: async () => evidenceOf(),
      now: () => new Date('2026-01-01T10:00:00Z'),
    },
  })

  assert.equal(result.status, 'passed')
  assert.equal(result.passed, true)
  assert.equal(result.rounds, 2)
  assert.equal(result.total, 86)
  assert.equal(result.planner, 'openai-codex/gpt-5-codex')
  assert.equal(result.executor, 'commandcode/claude-opus-5')
  assert.equal(calls[0].preset, 'orchestrator-readonly')
  assert.equal(calls[1].preset, 'orchestrator-executor')
  assert.equal(calls[2].preset, 'orchestrator-readonly')

  const runDir = result.reportPath.replace(/report\.md$/, '')
  const files = await readdir(runDir)
  assert.ok(files.includes('plan.json'))
  assert.ok(files.includes('round-1-review.json'))
  assert.ok(files.includes('report.md'))
  const report = await readFile(result.reportPath, 'utf8')
  assert.match(report, /Verdict: \*\*PASSED\*\*/)
})

test('reports failure honestly after the round budget', async () => {
  const cwd = await makeCwd()
  const { spawn } = scriptedSpawn((options) => {
    if (options.outputSchema === undefined) return { stopReason: 'completed', text: 'did something', structured: undefined }
    if (!options.label.includes('reviewer')) return { stopReason: 'completed', text: 'plan', structured: PLAN }
    return {
      stopReason: 'completed',
      structured: { scores: scoresOf(50), criticalIssues: [], feedback: ['still broken'], nextActions: ['fix it'] },
    }
  })

  const result = await runOrchestration({
    ctx: fakeCtx(),
    config: normalizeConfig({ maxRounds: 3, artifactsDir: '.runs' }),
    agent: {},
    cwd,
    signal: new AbortController().signal,
    task: 'make the check pass',
    deps: { spawnRole: spawn, captureBaseline: baselineSequence(), collectEvidence: async () => evidenceOf() },
  })

  assert.equal(result.status, 'failed')
  assert.equal(result.rounds, 3)
  assert.match(result.summary, /Not accepted after 3 round/)
})

test('stops early when the score regresses instead of improving', async () => {
  const cwd = await makeCwd()
  let round = 0
  const totals = [80, 70, 95]
  const { spawn } = scriptedSpawn((options) => {
    if (options.outputSchema === undefined) return { stopReason: 'completed', text: 'work', structured: undefined }
    if (!options.label.includes('reviewer')) return { stopReason: 'completed', text: 'plan', structured: PLAN }
    const value = totals[round] ?? 95
    round += 1
    return { stopReason: 'completed', structured: { scores: scoresOf(value), criticalIssues: [], feedback: [], nextActions: [] } }
  })

  const result = await runOrchestration({
    ctx: fakeCtx(),
    config: normalizeConfig({ minScore: 90, maxRounds: 4, artifactsDir: '.runs' }),
    agent: {},
    cwd,
    signal: new AbortController().signal,
    task: 'make the check pass',
    deps: { spawnRole: spawn, captureBaseline: baselineSequence(), collectEvidence: async () => evidenceOf() },
  })

  assert.equal(result.rounds, 2)
  assert.equal(result.status, 'failed')
  assert.ok(result.warnings.some((warning) => /stopped early/.test(warning)))
  assert.match(result.summary, /Stopped early on a score regression/)
})

test('a critical issue fails the round regardless of score', async () => {
  const cwd = await makeCwd()
  const { spawn } = scriptedSpawn((options) => {
    if (options.outputSchema === undefined) return { stopReason: 'completed', text: 'work', structured: undefined }
    if (!options.label.includes('reviewer')) return { stopReason: 'completed', text: 'plan', structured: PLAN }
    return {
      stopReason: 'completed',
      structured: {
        scores: scoresOf(95),
        criticalIssues: [{ dimension: 'security', summary: 'private key committed', evidence: 'keys.txt' }],
        feedback: [],
        nextActions: [],
      },
    }
  })

  const result = await runOrchestration({
    ctx: fakeCtx(),
    config: normalizeConfig({ maxRounds: 1, artifactsDir: '.runs' }),
    agent: {},
    cwd,
    signal: new AbortController().signal,
    task: 'make the check pass',
    deps: { spawnRole: spawn, captureBaseline: baselineSequence(), collectEvidence: async () => evidenceOf() },
  })

  assert.equal(result.passed, false)
  assert.match(result.summary, /critical issue/)
})

test('a planner without a structured plan aborts with a diagnostic', async () => {
  const cwd = await makeCwd()
  const { spawn } = scriptedSpawn(() => ({ stopReason: 'error', text: 'I could not plan', structured: undefined, diagnostic: 'model refused' }))

  await assert.rejects(
    runOrchestration({
      ctx: fakeCtx(),
      config: normalizeConfig({ artifactsDir: '.runs' }),
      agent: {},
      cwd,
      signal: new AbortController().signal,
      task: 'make the check pass',
      deps: { spawnRole: spawn, captureBaseline: baselineSequence(), collectEvidence: async () => evidenceOf() },
    }),
    /the planner returned no structured plan.*model refused/s,
  )
})

test('a reviewer without a structured review ends the run without inventing a score', async () => {
  const cwd = await makeCwd()
  const { spawn } = scriptedSpawn((options) => {
    if (options.outputSchema === undefined) return { stopReason: 'completed', text: 'work', structured: undefined }
    if (!options.label.includes('reviewer')) return { stopReason: 'completed', text: 'plan', structured: PLAN }
    return { stopReason: 'error', text: 'review failed', structured: undefined, diagnostic: 'schema mismatch' }
  })

  const result = await runOrchestration({
    ctx: fakeCtx(),
    config: normalizeConfig({ artifactsDir: '.runs' }),
    agent: {},
    cwd,
    signal: new AbortController().signal,
    task: 'make the check pass',
    deps: { spawnRole: spawn, captureBaseline: baselineSequence(), collectEvidence: async () => evidenceOf() },
  })

  assert.equal(result.status, 'failed')
  assert.equal(result.passed, false)
  assert.equal(result.total, 0)
  assert.ok(result.warnings.some((warning) => /no structured review/.test(warning)))
})
