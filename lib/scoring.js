/**
 * Weighted five-axis scoring and the pass gate.
 *
 * The reviewer model supplies five dimension scores; nothing else. The total,
 * the floor check, and the verdict are computed here so the outcome is a pure
 * function of the model's judgements and the configured policy.
 * @module dsh-orchestrator/scoring
 */
import { DIMENSIONS } from './config.js'

/**
 * Coerce one raw score into 0-100.
 * @param value - candidate score.
 * @param fallback - value used when the candidate is not a finite number.
 * @returns the clamped, rounded score.
 */
export function clampScore(value, fallback = 0) {
  const numeric = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(numeric)) return fallback
  return Math.round(Math.min(100, Math.max(0, numeric)) * 10) / 10
}

/**
 * Read the five declared dimensions out of a structured review payload.
 * @param raw - the reviewer's `scores` object.
 * @returns one clamped score per dimension, in declaration order.
 */
export function normalizeScores(raw = {}) {
  const scores = {}
  for (const dimension of DIMENSIONS) {
    scores[dimension] = clampScore(raw?.[dimension], 0)
  }
  return scores
}

/**
 * Weighted total over normalized weights.
 * @param scores - normalized scores.
 * @param weights - weights keyed by dimension; renormalized defensively.
 * @returns the total in 0-100, rounded to one decimal.
 */
export function weightedTotal(scores, weights) {
  const sum = DIMENSIONS.reduce((total, dimension) => total + (weights?.[dimension] ?? 0), 0)
  const divisor = sum > 0 ? sum : 1
  let total = 0
  for (const dimension of DIMENSIONS) {
    total += (weights?.[dimension] ?? 0) * (scores?.[dimension] ?? 0)
  }
  return Math.round((total / divisor) * 10) / 10
}

/**
 * Apply the acceptance gate.
 * @param input - normalized scores, weighted total, blocking issues, and policy.
 * @returns the verdict plus human-readable reasons for it.
 */
export function decide({ scores, total, criticalIssues = [], minScore, dimensionFloor }) {
  const reasons = []
  if (total < minScore) {
    reasons.push(`total ${total} is below the acceptance threshold ${minScore}`)
  }
  for (const dimension of DIMENSIONS) {
    if (scores[dimension] < dimensionFloor) {
      reasons.push(`${dimension} scored ${scores[dimension]}, below the per-dimension floor ${dimensionFloor}`)
    }
  }
  const blocking = Array.isArray(criticalIssues) ? criticalIssues : []
  if (blocking.length > 0) {
    reasons.push(`${blocking.length} critical issue(s) remain`)
  }
  return { pass: reasons.length === 0, reasons }
}

/**
 * Merge the reviewer's directives into one executor-facing feedback block.
 * @param review - normalized review payload.
 * @returns the feedback lines, most actionable first.
 */
export function feedbackLines(review) {
  const lines = []
  for (const issue of review?.criticalIssues ?? []) {
    const where = issue?.evidence ? ` (${issue.evidence})` : ''
    lines.push(`CRITICAL · ${issue?.dimension ?? 'unknown'}: ${issue?.summary ?? 'unspecified'}${where}`)
  }
  for (const line of review?.nextActions ?? []) lines.push(`NEXT: ${line}`)
  for (const line of review?.feedback ?? []) lines.push(`FEEDBACK: ${line}`)
  return lines
}
