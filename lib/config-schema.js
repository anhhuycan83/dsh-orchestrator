/**
 * Schemastery declaration of the row configuration.
 *
 * Kept apart from `config.js` so the normalization logic (and everything that
 * imports it) stays free of third-party imports and can be unit-tested with a
 * plain `node --test` run outside a booted harness.
 * @module dsh-orchestrator/config-schema
 */
import z from '@deepseek-ai/schemastery'
import { DEFAULT_WEIGHTS } from './config.js'

export const Config = z.object({
  enabled: z.boolean().default(true),

  plannerProvider: z.string().default('openai-codex'),
  plannerModel: z.string().default(''),
  plannerEffort: z.string().default(''),

  executorProvider: z.string().default('commandcode'),
  executorModel: z.string().default(''),
  executorEffort: z.string().default(''),

  subagentProvider: z.string().default('spawn'),

  minScore: z.number().default(70),
  maxRounds: z.number().default(4),
  dimensionFloor: z.number().default(40),

  weightCorrectness: z.number().default(DEFAULT_WEIGHTS.correctness),
  weightCodeQuality: z.number().default(DEFAULT_WEIGHTS.codeQuality),
  weightSecurity: z.number().default(DEFAULT_WEIGHTS.security),
  weightPerformance: z.number().default(DEFAULT_WEIGHTS.performance),
  weightMaintainability: z.number().default(DEFAULT_WEIGHTS.maintainability),

  runTests: z.boolean().default(true),
  testCommand: z.string().default(''),
  testTimeoutMs: z.number().default(180000),

  collectDiff: z.boolean().default(true),
  maxDiffChars: z.number().default(40000),
  maxReportChars: z.number().default(8000),

  strictReadOnly: z.boolean().default(true),
  stopOnScoreRegression: z.boolean().default(true),
  regressionSlack: z.number().default(5),

  artifactsDir: z.string().default('.dsh/orchestrator/runs'),
  keepArtifacts: z.boolean().default(true),
})
