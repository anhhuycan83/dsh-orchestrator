/**
 * Configuration constants and normalization for the orchestrator tool row.
 *
 * Every field is a flat scalar so the row's config stays editable in the Web
 * preset editor (which addresses `config.plugins` rows by id) without a
 * bespoke settings surface. The schemastery declaration lives in
 * `config-schema.js` so this module stays dependency-free and unit-testable.
 * @module dsh-orchestrator/config
 */

/** Review dimensions, in report order. */
export const DIMENSIONS = Object.freeze([
  'correctness',
  'codeQuality',
  'security',
  'performance',
  'maintainability',
])

/** Weights from the reference five-axis model (sum 1). */
export const DEFAULT_WEIGHTS = Object.freeze({
  correctness: 0.25,
  codeQuality: 0.2,
  security: 0.2,
  performance: 0.15,
  maintainability: 0.2,
})

/** Preset ids this package declares. */
export const PRESETS = Object.freeze({
  orchestrator: 'orchestrator',
  executor: 'orchestrator-executor',
  readonly: 'orchestrator-readonly',
})

const clamp = (value, low, high) => Math.min(high, Math.max(low, value))

/**
 * Coerce a raw row config into a validated, internally consistent snapshot.
 * @param raw - config supplied by the loader (already schema-defaulted).
 * @returns normalized settings, including a weight map that sums to 1.
 */
export function normalizeConfig(raw = {}) {
  const maxRounds = Number.isFinite(raw.maxRounds) ? Math.trunc(raw.maxRounds) : 4
  const minScore = Number.isFinite(raw.minScore) ? raw.minScore : 70
  const dimensionFloor = Number.isFinite(raw.dimensionFloor) ? raw.dimensionFloor : 40
  const weights = {
    correctness: weight(raw.weightCorrectness, DEFAULT_WEIGHTS.correctness),
    codeQuality: weight(raw.weightCodeQuality, DEFAULT_WEIGHTS.codeQuality),
    security: weight(raw.weightSecurity, DEFAULT_WEIGHTS.security),
    performance: weight(raw.weightPerformance, DEFAULT_WEIGHTS.performance),
    maintainability: weight(raw.weightMaintainability, DEFAULT_WEIGHTS.maintainability),
  }
  const sum = DIMENSIONS.reduce((total, dimension) => total + weights[dimension], 0)
  if (sum <= 0) {
    for (const dimension of DIMENSIONS) weights[dimension] = DEFAULT_WEIGHTS[dimension]
  } else if (Math.abs(sum - 1) > 1e-9) {
    for (const dimension of DIMENSIONS) weights[dimension] = weights[dimension] / sum
  }

  return {
    enabled: raw.enabled !== false,
    planner: {
      provider: nonEmpty(raw.plannerProvider) ?? 'openai-codex',
      model: nonEmpty(raw.plannerModel) ?? '',
      effort: nonEmpty(raw.plannerEffort) ?? '',
    },
    executor: {
      provider: nonEmpty(raw.executorProvider) ?? 'commandcode',
      model: nonEmpty(raw.executorModel) ?? '',
      effort: nonEmpty(raw.executorEffort) ?? '',
    },
    subagentProvider: nonEmpty(raw.subagentProvider) ?? 'spawn',
    gate: {
      minScore: clamp(minScore, 1, 100),
      maxRounds: clamp(maxRounds, 1, 12),
      dimensionFloor: clamp(dimensionFloor, 0, 100),
      weights,
      stopOnScoreRegression: raw.stopOnScoreRegression !== false,
      regressionSlack: Number.isFinite(raw.regressionSlack) ? Math.max(0, raw.regressionSlack) : 5,
    },
    evidence: {
      collectDiff: raw.collectDiff !== false,
      maxDiffChars: clamp(Number.isFinite(raw.maxDiffChars) ? raw.maxDiffChars : 40000, 2000, 400000),
      maxReportChars: clamp(Number.isFinite(raw.maxReportChars) ? raw.maxReportChars : 8000, 1000, 100000),
      runTests: raw.runTests !== false,
      testCommand: nonEmpty(raw.testCommand) ?? '',
      testTimeoutMs: clamp(Number.isFinite(raw.testTimeoutMs) ? raw.testTimeoutMs : 180000, 5000, 1800000),
    },
    strictReadOnly: raw.strictReadOnly !== false,
    artifactsDir: nonEmpty(raw.artifactsDir) ?? '.dsh/orchestrator/runs',
    keepArtifacts: raw.keepArtifacts !== false,
  }
}

function weight(value, fallback) {
  return Number.isFinite(value) && value >= 0 ? value : fallback
}

function nonEmpty(value) {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}
