/**
 * The `orchestrator_run` tool, mounted only by the public Orchestrator preset.
 *
 * The executor and read-only role presets deliberately do not mount this row,
 * so a child cannot recurse into the loop even if it would want to.
 * @module dsh-orchestrator/tools
 */
import { defineTool } from '@deepseek-ai/dsh-tools'
import { normalizeConfig } from './config.js'
import { Config as RowConfig } from './config-schema.js'
import { runOrchestration } from './loop.js'
import { registeredTools } from './state.js'

/** Stable Loader identity. */
export const name = 'orchestrator-tools'

/** Services the tool needs; all are Host services reachable from the preset scope. */
export const inject = ['tools', 'llm', 'subagents', 'workingDirectory']

/** Row configuration (see `config.js` for field meanings). */
export const Config = RowConfig

const SCORE_OBJECT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    correctness: { type: 'number', required: true },
    codeQuality: { type: 'number', required: true },
    security: { type: 'number', required: true },
    performance: { type: 'number', required: true },
    maintainability: { type: 'number', required: true },
  },
}

/**
 * Register the orchestrator tool.
 * @param ctx - preset-scoped context carrying the required services.
 * @param config - normalized-preset row configuration.
 */
export function apply(ctx, config) {
  const settings = normalizeConfig(config)
  if (!settings.enabled) {
    ctx.logger?.info?.('dsh-orchestrator: disabled by configuration; orchestrator_run was not registered')
    return
  }

  ctx.tools.register(defineTool({
    name: 'orchestrator_run',
    description: [
      'Run one Planner → Executor → Reviewer loop for an implementation task in this workspace.',
      'A Codex planner writes a structured plan, a CommandCode executor implements it, and a Codex reviewer scores the resulting workspace on correctness, code quality, security, performance, and maintainability (weights 0.25/0.20/0.20/0.15/0.20).',
      'Below the acceptance threshold the reviewer feedback returns to the executor for another round, up to the configured maximum.',
      'Use this instead of implementing the task yourself. Prefer one precise call over several.',
    ].join(' '),
    parameters: {
      task: {
        type: 'string',
        required: true,
        description: 'The implementation task, stated precisely: what must change, where, and what "done" means. The planner and executor both see this text.',
      },
      max_rounds: {
        type: 'integer',
        description: 'Override the configured round budget (1-12).',
      },
      min_score: {
        type: 'integer',
        description: 'Override the acceptance threshold (1-100).',
      },
      test_command: {
        type: 'string',
        description: 'A verification command to run after each execution round and hand to the reviewer as evidence (for example "pnpm test").',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          status: { type: 'string', required: true, enum: ['passed', 'failed'] },
          passed: { type: 'boolean', required: true },
          rounds: { type: 'integer', required: true },
          total: { type: 'number', required: true },
          scores: { ...SCORE_OBJECT, required: true },
          reportPath: { type: 'string', required: true },
          planPath: { type: 'string', required: true },
          planner: { type: 'string', required: true },
          executor: { type: 'string', required: true },
          summary: { type: 'string', required: true },
          warnings: { type: 'array', required: true, items: { type: 'string' } },
        },
      },
      render: (_args, value) => {
        const lines = [
          `${value.passed ? 'PASSED' : 'NOT ACCEPTED'} — ${value.rounds} round(s), last total ${value.total}`,
          `planner/reviewer: ${value.planner} · executor: ${value.executor}`,
          `scores: correctness ${value.scores.correctness}, code quality ${value.scores.codeQuality}, security ${value.scores.security}, performance ${value.scores.performance}, maintainability ${value.scores.maintainability}`,
          value.summary,
          `report: ${value.reportPath}`,
        ]
        if (value.warnings.length > 0) {
          lines.push('warnings:')
          for (const warning of value.warnings) lines.push(`- ${warning}`)
        }
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    async execute(args, exec) {
      const agent = exec.agent
      if (agent === undefined) throw new Error('orchestrator_run requires an agent Session')
      const cwd = await ctx.workingDirectory.ensure(agent, exec.signal)
      return runOrchestration({
        ctx,
        config: settings,
        agent,
        cwd,
        signal: exec.signal,
        task: args.task,
        overrides: {
          maxRounds: args.max_rounds,
          minScore: args.min_score,
          testCommand: args.test_command,
        },
      })
    },
  }))

  ctx.logger?.info?.(
    `dsh-orchestrator: orchestrator_run registered (planner ${settings.planner.provider}, `
    + `executor ${settings.executor.provider}, gate ${settings.gate.minScore}/${settings.gate.maxRounds} rounds)`,
  )
  registeredTools.add('orchestrator_run')
}
