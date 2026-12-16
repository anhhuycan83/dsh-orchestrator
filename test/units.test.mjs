import test from 'node:test'
import assert from 'node:assert/strict'

import { DEFAULT_WEIGHTS, DIMENSIONS, PRESETS, normalizeConfig } from '../lib/config.js'
import { clampScore, decide, feedbackLines, normalizeScores, weightedTotal } from '../lib/scoring.js'
import { cutMiddle, isIgnoredStatus, mutationDetected, mutationDifference } from '../lib/evidence.js'
import { pickModel } from '../lib/loop.js'

test('default weights are the five-axis model from the reference implementation', () => {
  assert.deepEqual({ ...DEFAULT_WEIGHTS }, {
    correctness: 0.25,
    codeQuality: 0.2,
    security: 0.2,
    performance: 0.15,
    maintainability: 0.2,
  })
  const sum = DIMENSIONS.reduce((total, dimension) => total + DEFAULT_WEIGHTS[dimension], 0)
  assert.ok(Math.abs(sum - 1) < 1e-9)
})

test('normalizeConfig renormalizes weights that do not sum to one', () => {
  const config = normalizeConfig({ weightCorrectness: 2, weightCodeQuality: 2, weightSecurity: 2, weightPerformance: 2, weightMaintainability: 2 })
  const sum = DIMENSIONS.reduce((total, dimension) => total + config.gate.weights[dimension], 0)
  assert.ok(Math.abs(sum - 1) < 1e-9)
  assert.equal(config.gate.weights.correctness, 0.2)
})

test('normalizeConfig clamps the gate and evidence budgets', () => {
  const config = normalizeConfig({ maxRounds: 99, minScore: 0, dimensionFloor: 400, maxDiffChars: 10 })
  assert.equal(config.gate.maxRounds, 12)
  assert.equal(config.gate.minScore, 1)
  assert.equal(config.gate.dimensionFloor, 100)
  assert.equal(config.evidence.maxDiffChars, 2000)
  assert.equal(config.planner.provider, 'openai-codex')
  assert.equal(config.executor.provider, 'commandcode')
})

test('clampScore and weightedTotal keep scores inside the rubric scale', () => {
  assert.equal(clampScore(120), 100)
  assert.equal(clampScore(-5), 0)
  assert.equal(clampScore('87.44'), 87.4)
  assert.equal(clampScore(undefined, 50), 50)

  const scores = normalizeScores({ correctness: 90, codeQuality: 80, security: 70, performance: 60, maintainability: 100 })
  assert.equal(weightedTotal(scores, DEFAULT_WEIGHTS), 81.5)
})

test('decide passes only above the threshold with no critical issue and no floored dimension', () => {
  const strong = { correctness: 90, codeQuality: 85, security: 88, performance: 80, maintainability: 85 }
  assert.equal(decide({ scores: strong, total: weightedTotal(strong, DEFAULT_WEIGHTS), criticalIssues: [], minScore: 70, dimensionFloor: 40 }).pass, true)

  const low = { ...strong, security: 30 }
  const lowVerdict = decide({ scores: low, total: weightedTotal(low, DEFAULT_WEIGHTS), criticalIssues: [], minScore: 70, dimensionFloor: 40 })
  assert.equal(lowVerdict.pass, false)
  assert.match(lowVerdict.reasons.join(' '), /security scored 30/)

  const critical = decide({
    scores: strong,
    total: weightedTotal(strong, DEFAULT_WEIGHTS),
    criticalIssues: [{ dimension: 'security', summary: 'token logged' }],
    minScore: 70,
    dimensionFloor: 40,
  })
  assert.equal(critical.pass, false)
  assert.match(critical.reasons.join(' '), /critical issue/)
})

test('feedbackLines puts critical issues before next actions', () => {
  const lines = feedbackLines({
    criticalIssues: [{ dimension: 'correctness', summary: 'build fails', evidence: 'src/a.ts:3' }],
    nextActions: ['fix the import'],
    feedback: ['naming'],
  })
  assert.equal(lines[0], 'CRITICAL · correctness: build fails (src/a.ts:3)')
  assert.deepEqual(lines.slice(1), ['NEXT: fix the import', 'FEEDBACK: naming'])
})

test('cutMiddle keeps both ends and states what it dropped', () => {
  const text = 'a'.repeat(1000)
  const cut = cutMiddle(text, 100)
  assert.ok(cut.length < text.length + 80)
  assert.match(cut, /characters omitted by dsh-orchestrator/)
  assert.equal(cutMiddle('short', 100), 'short')
})

test('mutationDetected notices added, removed, and replaced status lines', () => {
  const baseline = { repo: true, porcelain: [' M a.ts'] }
  assert.equal(mutationDetected(baseline, [' M a.ts']), false)
  assert.equal(mutationDetected(baseline, [' M a.ts', ' M b.ts']), true)
  assert.equal(mutationDetected(baseline, [' M b.ts']), true)
  assert.equal(mutationDetected({ repo: false }, [' M b.ts']), false)
})

test('mutationDifference names the lines a role introduced', () => {
  const baseline = { repo: true, porcelain: [' M a.ts'] }
  assert.deepEqual(mutationDifference(baseline, [' M a.ts', '?? new.ts']), ['?? new.ts'])
  const removals = mutationDifference(baseline, [])
  assert.equal(removals.length, 1)
  assert.ok(removals[0].startsWith('removed:'))
})

test('the run own artifacts never count as a role mutating the tree', () => {
  assert.equal(isIgnoredStatus('?? .dsh/orchestrator/runs/20261216-083346-ab25/plan.json', ['.dsh/orchestrator/runs']), true)
  // git collapses an untracked tree to its topmost directory
  assert.equal(isIgnoredStatus('?? .dsh/', ['.dsh/orchestrator/runs']), true)
  assert.equal(isIgnoredStatus('?? .dsh/', ['.dsh']), true)
  assert.equal(isIgnoredStatus(' M math.js', ['.dsh']), false)
  assert.equal(isIgnoredStatus('?? src/new-file.ts', ['.dsh/orchestrator/runs']), false)
  assert.equal(isIgnoredStatus('R  old.ts -> .dsh/orchestrator/runs/x.json', ['.dsh/orchestrator/runs']), true)
})

test('pickModel prefers provider-appropriate models, newest version first', () => {
  const codexCatalog = ['gpt-5.6-luna', 'gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-6-astra', 'gpt-6.2-astra', 'gpt-6.2-sol']
  assert.equal(pickModel(codexCatalog, 'openai-codex'), 'gpt-6.2-sol')
  const commandCatalog = ['gpt-5.6-luna', 'Qwen/Qwen3.8-Max', 'Qwen/Qwen4-Max', 'moonshotai/Kimi-K2.7-Code']
  assert.equal(pickModel(commandCatalog, 'commandcode'), 'moonshotai/Kimi-K2.7-Code')
  assert.equal(pickModel(['only-model'], 'commandcode'), 'only-model')
  assert.equal(pickModel(['glm-5', 'claude-opus-5-5', 'claude-sonnet-4-6'], 'unknown-provider'), 'claude-opus-5-5')
})

test('preset ids are the ones the loop spawns', () => {
  assert.equal(PRESETS.orchestrator, 'orchestrator')
  assert.notEqual(PRESETS.orchestrator, PRESETS.executor)
  assert.notEqual(PRESETS.executor, PRESETS.readonly)
})
