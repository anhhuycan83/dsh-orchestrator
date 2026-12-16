/**
 * The plan → execute → review state machine.
 *
 * Deterministic on purpose: the plugin — not a model — decides how many rounds
 * run, how the five scores combine, and when the loop stops. Every role call is
 * an injected dependency so the machine is testable without a model.
 * @module dsh-orchestrator/loop
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { PRESETS } from './config.js'
import { PLAN_SCHEMA, REVIEW_SCHEMA } from './schemas.js'
import { captureBaseline, collectEvidence, cutMiddle, mutationDifference } from './evidence.js'
import { decide, feedbackLines, normalizeScores, weightedTotal } from './scoring.js'
import { spawnRole } from './roles.js'
import { executorPrompt, plannerPrompt, reviewerPrompt } from './prompts.js'
import { DIMENSIONS } from './config.js'

/**
 * Resolve one role's provider/model route.
 * @param ctx - context carrying the `llm` service.
 * @param role - configured provider, model, and effort.
 * @param which - role label used in diagnostics.
 * @returns the exact route, with the model resolved when the config left it empty.
 */
export async function resolveRoute(ctx, role, which) {
  const llm = ctx.llm
  if (llm === undefined) throw new Error('orchestrator: the llm service is unavailable in this composition')

  let providers = []
  try {
    providers = (llm.listProviders?.() ?? []).map((info) => info?.id ?? info?.provider ?? info?.name).filter(Boolean)
  } catch {
    providers = []
  }
  if (providers.length > 0 && !providers.includes(role.provider)) {
    throw new Error(
      `orchestrator: the ${which} provider "${role.provider}" is not registered. `
      + `Registered providers: ${providers.join(', ')}. `
      + 'Install and sign in the matching provider plugin, or change the provider in this preset row config.',
    )
  }

  let model = role.model
  if (!model) {
    let models = []
    try {
      models = await llm.listModels(role.provider)
    } catch (error) {
      throw new Error(`orchestrator: could not list models for provider "${role.provider}": ${String(error?.message ?? error)}`)
    }
    const ids = (models ?? []).map((info) => info?.id).filter((id) => typeof id === 'string' && id.length > 0)
    if (ids.length === 0) {
      throw new Error(
        `orchestrator: provider "${role.provider}" advertises no models, so the ${which} route cannot be resolved. `
        + 'Set an explicit model in this preset row config.',
      )
    }
    model = pickModel(ids, role.provider)
  }
  return { provider: role.provider, model, effort: role.effort || undefined, resolvedModel: role.model ? false : true }
}

/**
 * Choose a default model from a provider catalog.
 *
 * Provider catalogs are ordered by the vendor, not by capability, and their ids
 * carry version numbers (`gpt-6.2-sol`, `Qwen3.8-Max`). Rank the candidates the
 * provider-name preference accepts by their numeric version, newest first, so a
 * later catalog release wins without a code change.
 * @param ids - advertised model ids.
 * @param provider - provider route, which selects the preference list.
 * @returns the preferred model id.
 */
export function pickModel(ids, provider) {
  const preferences = provider === 'openai-codex'
    ? [/sol/i, /codex/i, /^gpt-6/i, /^gpt-5/i]
    : [/code/i, /max/i, /opus/i, /sonnet/i, /pro/i]
  for (const pattern of preferences) {
    const matches = ids.filter((id) => pattern.test(id))
    if (matches.length > 0) return newestFirst(matches)[0]
  }
  return newestFirst(ids)[0]
}

/**
 * Order model ids by their dotted numeric version, descending.
 * @param ids - candidate ids.
 * @returns a sorted copy; ties keep catalog order.
 */
function newestFirst(ids) {
  const version = (id) => {
    const match = /(\d+(?:\.\d+)*)/.exec(id)
    if (match === null) return [0]
    return match[1].split('.').map((part) => Number(part) || 0)
  }
  return [...ids].sort((left, right) => {
    const a = version(left)
    const b = version(right)
    const length = Math.max(a.length, b.length)
    for (let index = 0; index < length; index += 1) {
      const diff = (b[index] ?? 0) - (a[index] ?? 0)
      if (diff !== 0) return diff
    }
    return 0
  })
}

/**
 * Run one orchestration: plan once, then execute and review until the gate
 * passes or the round budget runs out.
 * @param input - context, config, calling agent, cwd, task, and overrides.
 * @returns the tool result value.
 */
export async function runOrchestration(input) {
  const { ctx, config, agent, cwd, signal, task, overrides = {}, deps = {} } = input
  const spawn = deps.spawnRole ?? spawnRole
  const baselineOf = deps.captureBaseline ?? captureBaseline
  const evidenceOf = deps.collectEvidence ?? collectEvidence
  const resolve = deps.resolveRoute ?? resolveRoute
  const now = deps.now ?? (() => new Date())

  const policy = {
    ...config,
    gate: {
      ...config.gate,
      maxRounds: clampInt(overrides.maxRounds, config.gate.maxRounds, 1, 12),
      minScore: clampInt(overrides.minScore, config.gate.minScore, 1, 100),
    },
    evidence: {
      ...config.evidence,
      testCommand: nonEmpty(overrides.testCommand) ?? config.evidence.testCommand,
    },
  }

  const routes = {
    planner: await resolve(ctx, policy.planner, 'planner/reviewer'),
    executor: await resolve(ctx, policy.executor, 'executor'),
  }

  const runId = makeRunId(now())
  const startedAt = now()
  const runDir = join(cwd, policy.artifactsDir, runId)
  // This run's own artifacts live in the workspace; they must never register as
  // a read-only role mutating the tree.
  const ignorePaths = [policy.artifactsDir]
  const warnings = []
  if (policy.keepArtifacts) {
    try {
      await mkdir(runDir, { recursive: true })
    } catch (error) {
      warnings.push(`could not create the artifact directory ${runDir}: ${String(error?.message ?? error)}`)
    }
  }

  const baseline = await baselineOf(cwd, signal, ignorePaths)

  // ---- Plan ----------------------------------------------------------------
  signal.throwIfAborted()
  const planRun = await spawn(ctx, {
    preset: PRESETS.readonly,
    provider: routes.planner.provider,
    model: routes.planner.model,
    effort: routes.planner.effort,
    prompt: plannerPrompt({ task, cwd }),
    outputSchema: PLAN_SCHEMA,
    label: `orchestrator planner (${runId})`,
    cwd,
    parent: agent,
    signal,
    subagentProvider: policy.subagentProvider,
  })
  if (planRun.structured === undefined) {
    throw new Error(
      `orchestrator: the planner returned no structured plan (stop reason: ${planRun.stopReason})`
      + `${planRun.diagnostic ? `: ${planRun.diagnostic}` : ''}. `
      + (planRun.text ? `Planner text: ${cutMiddle(planRun.text, 1200)}` : ''),
    )
  }
  const plan = planRun.structured
  const planPath = join(runDir, 'plan.json')
  await writeArtifact(planPath, JSON.stringify(plan, null, 2), warnings)

  const afterPlan = await baselineOf(cwd, signal, ignorePaths)
  const planMutation = mutationDifference(baseline, afterPlan.porcelain)
  if (planMutation.length > 0) {
    warnings.push(`the planner modified the workspace even though it is read-only: ${planMutation.join(' | ')}`)
  }

  // ---- Execute / review loop ----------------------------------------------
  const roundLog = []
  let feedback = []
  let previousTotal = null
  let lastReview = null
  let lastScores = normalizeScores({})
  let lastTotal = 0
  let lastVerdict = { pass: false, reasons: ['no execution round completed'] }
  let roundsDone = 0
  let stoppedByRegression = false

  for (let round = 1; round <= policy.gate.maxRounds; round += 1) {
    signal.throwIfAborted()
    roundsDone = round

    const executorRun = await spawn(ctx, {
      preset: PRESETS.executor,
      provider: routes.executor.provider,
      model: routes.executor.model,
      effort: routes.executor.effort,
      prompt: executorPrompt({
        task,
        plan,
        round,
        maxRounds: policy.gate.maxRounds,
        feedback,
        cwd,
        testCommand: policy.evidence.testCommand,
      }),
      label: `orchestrator executor r${round} (${runId})`,
      cwd,
      parent: agent,
      signal,
      subagentProvider: policy.subagentProvider,
    })
    if (executorRun.stopReason !== 'completed') {
      warnings.push(`round ${round}: the executor ended with stop reason ${executorRun.stopReason}`)
    }
    await writeArtifact(join(runDir, `round-${round}-executor.md`), executorRun.text || '(no report)', warnings)

    const evidence = await evidenceOf({ cwd, baseline, config: policy, signal, ignore: ignorePaths })
    await writeArtifact(join(runDir, `round-${round}-evidence.diff`), evidence.diff || '(no tracked changes)', warnings)

    const reviewerRun = await spawn(ctx, {
      preset: PRESETS.readonly,
      provider: routes.planner.provider,
      model: routes.planner.model,
      effort: routes.planner.effort,
      prompt: reviewerPrompt({
        task,
        plan,
        executorReport: executorRun.text,
        evidence,
        round,
        maxReportChars: policy.evidence.maxReportChars,
      }),
      outputSchema: REVIEW_SCHEMA,
      label: `orchestrator reviewer r${round} (${runId})`,
      cwd,
      parent: agent,
      signal,
      subagentProvider: policy.subagentProvider,
    })

    if (reviewerRun.structured === undefined) {
      warnings.push(`round ${round}: the reviewer returned no structured review (stop reason: ${reviewerRun.stopReason})`)
      lastVerdict = { pass: false, reasons: [`round ${round}: the reviewer returned no structured review`] }
      roundLog.push({ round, total: null, scores: null, verdict: lastVerdict, executorStop: executorRun.stopReason })
      break
    }

    const review = reviewerRun.structured
    const scores = normalizeScores(review.scores)
    const total = weightedTotal(scores, policy.gate.weights)
    const verdict = decide({
      scores,
      total,
      criticalIssues: review.criticalIssues ?? [],
      minScore: policy.gate.minScore,
      dimensionFloor: policy.gate.dimensionFloor,
    })

    const afterReview = await baselineOf(cwd, signal, ignorePaths)
    const reviewerMutation = mutationDifference(
      { repo: evidence.repo, porcelain: evidence.porcelain },
      afterReview.porcelain,
    )
    if (reviewerMutation.length > 0) {
      warnings.push(`round ${round}: the reviewer modified the workspace even though it is read-only: ${reviewerMutation.join(' | ')}`)
      if (policy.strictReadOnly) {
        verdict.pass = false
        verdict.reasons = [...verdict.reasons, 'a read-only role modified the workspace during review']
      }
    }

    await writeArtifact(join(runDir, `round-${round}-review.json`), JSON.stringify(review, null, 2), warnings)

    lastReview = review
    lastScores = scores
    lastTotal = total
    lastVerdict = verdict
    roundLog.push({
      round,
      total,
      scores,
      verdict,
      critical: (review.criticalIssues ?? []).length,
      executorStop: executorRun.stopReason,
    })

    if (verdict.pass) break

    if (
      policy.gate.stopOnScoreRegression
      && previousTotal !== null
      && total <= previousTotal - policy.gate.regressionSlack
    ) {
      stoppedByRegression = true
      warnings.push(
        `stopped early: round ${round} scored ${total}, down from ${previousTotal} `
        + `(regression slack ${policy.gate.regressionSlack}); further rounds were not attempted`,
      )
      break
    }
    previousTotal = total
    feedback = feedbackLines(review)
  }

  // ---- Report --------------------------------------------------------------
  const finishedAt = now()
  const passed = Boolean(lastVerdict.pass)
  const report = renderReport({
    task,
    runId,
    startedAt,
    finishedAt,
    routes,
    policy,
    plan,
    planPath,
    roundLog,
    lastVerdict,
    warnings,
    passed,
    stoppedByRegression,
  })
  const reportPath = join(runDir, 'report.md')
  await writeArtifact(reportPath, report, warnings)

  return {
    status: passed ? 'passed' : 'failed',
    passed,
    rounds: roundsDone,
    total: lastTotal,
    scores: lastScores,
    reportPath,
    planPath,
    planner: `${routes.planner.provider}/${routes.planner.model}`,
    executor: `${routes.executor.provider}/${routes.executor.model}`,
    summary: summarize({ passed, lastVerdict, lastTotal, roundsDone, policy: policy.gate, stoppedByRegression }),
    warnings,
  }
}

function summarize({ passed, lastVerdict, lastTotal, roundsDone, policy, stoppedByRegression }) {
  const head = passed
    ? `Passed on round ${roundsDone} with ${lastTotal}/${policy.minScore} required.`
    : `Not accepted after ${roundsDone} round(s); last score ${lastTotal}/${policy.minScore} required.`
  const why = passed ? '' : ` Reasons: ${lastVerdict.reasons.join('; ')}.`
  const early = stoppedByRegression ? ' Stopped early on a score regression.' : ''
  return head + why + early
}

function renderReport(input) {
  const {
    task, runId, startedAt, finishedAt, routes, policy, plan, planPath,
    roundLog, lastVerdict, warnings, passed, stoppedByRegression,
  } = input
  const lines = []
  lines.push(`# Orchestrator run ${runId}`)
  lines.push('')
  lines.push(`- Verdict: **${passed ? 'PASSED' : 'NOT ACCEPTED'}**`)
  lines.push(`- Task: ${task}`)
  lines.push(`- Planner/Reviewer: \`${routes.planner.provider}/${routes.planner.model}\``)
  lines.push(`- Executor: \`${routes.executor.provider}/${routes.executor.model}\``)
  lines.push(`- Gate: total ≥ ${policy.gate.minScore}, every dimension ≥ ${policy.gate.dimensionFloor}, at most ${policy.gate.maxRounds} round(s)`)
  lines.push(`- Started: ${startedAt.toISOString()}`)
  lines.push(`- Finished: ${finishedAt.toISOString()}`)
  lines.push(`- Plan: ${planPath}`)
  lines.push('')
  lines.push('## Plan')
  lines.push('')
  lines.push(`**Goal:** ${plan?.goal ?? '(none)'}`)
  for (const step of plan?.steps ?? []) {
    lines.push(`- **${step.id}. ${step.title}** — ${step.action}`)
    if (step.acceptance) lines.push(`  - acceptance: ${step.acceptance}`)
  }
  if ((plan?.expected ?? []).length > 0) {
    lines.push('')
    lines.push('**Expected outcomes:**')
    for (const item of plan.expected) lines.push(`- ${item.check}${item.how ? ` _(${item.how})_` : ''}`)
  }
  lines.push('')
  lines.push('## Rounds')
  lines.push('')
  lines.push(`| Round | Total | ${DIMENSIONS.join(' | ')} | Critical | Verdict |`)
  lines.push(`| --- | --- | ${DIMENSIONS.map(() => '---').join(' | ')} | --- | --- |`)
  for (const entry of roundLog) {
    const scores = entry.scores ? DIMENSIONS.map((dimension) => entry.scores[dimension]).join(' | ') : DIMENSIONS.map(() => '–').join(' | ')
    lines.push(
      `| ${entry.round} | ${entry.total ?? '–'} | ${scores} | ${entry.critical ?? '–'} | `
      + `${entry.verdict.pass ? 'pass' : 'fail'} |`,
    )
  }
  lines.push('')
  if (!passed) {
    lines.push('## Why it did not pass')
    lines.push('')
    for (const reason of lastVerdict.reasons) lines.push(`- ${reason}`)
    lines.push('')
  }
  if (stoppedByRegression) {
    lines.push('> The loop stopped early because the score fell instead of rising; another round would have burned quota without evidence of progress.')
    lines.push('')
  }
  if (warnings.length > 0) {
    lines.push('## Warnings')
    lines.push('')
    for (const warning of warnings) lines.push(`- ${warning}`)
    lines.push('')
  }
  lines.push('## Artifacts')
  lines.push('')
  lines.push('- `plan.json` — the plan handed to the executor')
  lines.push('- `round-N-executor.md` — each round\'s executor report')
  lines.push('- `round-N-review.json` — each round\'s five-axis review')
  lines.push('- `round-N-evidence.diff` — the diff the reviewer judged')
  lines.push('')
  return lines.join('\n')
}

async function writeArtifact(pathname, content, warnings) {
  try {
    await mkdir(dirname(pathname), { recursive: true })
    await writeFile(pathname, content ?? '', 'utf8')
  } catch (error) {
    warnings.push(`could not write ${pathname}: ${String(error?.message ?? error)}`)
  }
}

function makeRunId(date) {
  const pad = (value) => String(value).padStart(2, '0')
  const stamp = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`
    + `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  return `${stamp}-${randomBytes(2).toString('hex')}`
}

function clampInt(value, fallback, low, high) {
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) return fallback
  return Math.min(high, Math.max(low, Math.trunc(numeric)))
}

function nonEmpty(value) {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}
