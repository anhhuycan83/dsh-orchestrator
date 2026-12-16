/**
 * The three preset compositions this package owns.
 *
 * `orchestrator` is the public one: a full working agent that also carries the
 * orchestration tool. The other two exist so each role's toolset is decided by
 * a declared composition rather than by prompt instructions:
 *
 * - `orchestrator-executor` — the working set (shell, filesystem, search, jobs).
 * - `orchestrator-readonly` — planning and review; no orchestration tool and no
 *   delegation, so a child cannot start another loop.
 * @module dsh-orchestrator/preset
 */
import { PRESETS } from './config.js'
import { EXECUTOR_PERSONA, ORCHESTRATOR_PERSONA, READONLY_PERSONA } from './prompts.js'

const isWindows = { __jsExpr: "process.platform === 'win32'" }
const notWindows = { __jsExpr: "process.platform !== 'win32'" }

/** Shell tools for both platforms; the disabled gate is resolved per host. */
const shellRows = () => [
  { id: 'tool-pwsh', name: '@deepseek-ai/dsh-tool-pwsh', disabled: notWindows },
  { id: 'tool-bash', name: '@deepseek-ai/dsh-tool-bash', disabled: isWindows },
]

/** Filesystem read/write plus search. */
const fileRows = () => [
  { id: 'tool-fs', name: '@deepseek-ai/dsh-tool-fs' },
  { id: 'tool-fs-search', name: '@deepseek-ai/dsh-tool-fs-search', config: { sampleOverCapGlobResults: false } },
]

/** Compaction keeps a long execution round inside the context window. */
const compactionRows = () => [
  {
    id: 'compaction',
    name: 'cordis:group',
    group: true,
    isolate: { compaction: true, toolResultPruner: true },
    config: [
      { id: 'compaction-basic', name: '@deepseek-ai/dsh-compaction-basic' },
      {
        id: 'tool-result-pruner',
        name: '@deepseek-ai/dsh-compaction-tool-result-pruner',
        config: { thresholdChars: 8192, headChars: 4096, tailChars: 1024 },
      },
    ],
  },
]

/**
 * Project the host row config onto the tool row config.
 * @param config - host row configuration.
 * @returns the flat scalar map the tool row understands.
 */
export function toolRowConfig(config = {}) {
  const keys = [
    'enabled',
    'plannerProvider', 'plannerModel', 'plannerEffort',
    'executorProvider', 'executorModel', 'executorEffort',
    'subagentProvider',
    'minScore', 'maxRounds', 'dimensionFloor',
    'weightCorrectness', 'weightCodeQuality', 'weightSecurity', 'weightPerformance', 'weightMaintainability',
    'runTests', 'testCommand', 'testTimeoutMs',
    'collectDiff', 'maxDiffChars', 'maxReportChars',
    'strictReadOnly', 'stopOnScoreRegression', 'regressionSlack',
    'artifactsDir', 'keepArtifacts',
  ]
  const projected = {}
  for (const key of keys) {
    if (config?.[key] !== undefined) projected[key] = config[key]
  }
  return projected
}

/**
 * Build every preset definition this package declares.
 * @param config - host row configuration.
 * @returns three preset definitions in roster order.
 */
export function buildPresets(config = {}) {
  const toolConfig = toolRowConfig(config)

  return [
    {
      id: PRESETS.orchestrator,
      name: 'Orchestrator (Codex planner + CommandCode executor)',
      description: 'Plans and reviews with Codex, delegates implementation to CommandCode, and loops until the five-axis review passes or the round budget runs out.',
      order: 40,
      plugins: [
        {
          id: 'persona',
          name: '@deepseek-ai/dsh-persona',
          config: {
            prefix: ORCHESTRATOR_PERSONA,
            suffix: 'Your working directory is the workspace root directory.',
          },
        },
        { id: 'agent-instructions', name: '@deepseek-ai/dsh-agent-instructions', config: { maxBytes: 65536 } },
        { id: 'time-context', name: '@deepseek-ai/dsh-time-context' },
        ...shellRows(),
        ...fileRows(),
        { id: 'tool-jobs', name: '@deepseek-ai/dsh-tool-jobs' },
        { id: 'tool-todo', name: '@deepseek-ai/dsh-tool-todo', config: { allowParallelInProgress: true } },
        { id: 'tool-ask-user', name: '@deepseek-ai/dsh-tool-ask-user' },
        { id: 'tool-web', name: '@deepseek-ai/dsh-tool-web', config: { fetch: true, searchTimeoutMs: 60000 } },
        { id: 'present', name: '@deepseek-ai/dsh-tool-present' },
        { id: 'skill-filesystem', name: '@deepseek-ai/dsh-skill-filesystem' },
        { id: 'tool-skill', name: '@deepseek-ai/dsh-tool-skill' },
        { id: 'orchestrator-tools', name: 'dsh-orchestrator/tools', config: toolConfig },
        ...compactionRows(),
      ],
    },
    {
      id: PRESETS.executor,
      name: 'Orchestrator · Executor (internal)',
      description: 'Role composition used by orchestrator_run for the CommandCode executor: shell, filesystem, search, jobs, compaction. Not meant to be selected for a conversation.',
      order: 41,
      plugins: [
        { id: 'persona', name: '@deepseek-ai/dsh-persona', config: { prefix: EXECUTOR_PERSONA } },
        { id: 'agent-instructions', name: '@deepseek-ai/dsh-agent-instructions', config: { maxBytes: 65536 } },
        { id: 'time-context', name: '@deepseek-ai/dsh-time-context' },
        ...shellRows(),
        ...fileRows(),
        { id: 'tool-jobs', name: '@deepseek-ai/dsh-tool-jobs' },
        { id: 'tool-todo', name: '@deepseek-ai/dsh-tool-todo', config: { allowParallelInProgress: false } },
        { id: 'skill-filesystem', name: '@deepseek-ai/dsh-skill-filesystem' },
        { id: 'tool-skill', name: '@deepseek-ai/dsh-tool-skill' },
        ...compactionRows(),
      ],
    },
    {
      id: PRESETS.readonly,
      name: 'Orchestrator · Planner/Reviewer (internal)',
      description: 'Role composition used by orchestrator_run for planning and review: read, search, and inspect only. No orchestration tool, so it cannot start another loop. Not meant to be selected for a conversation.',
      order: 42,
      plugins: [
        { id: 'persona', name: '@deepseek-ai/dsh-persona', config: { prefix: READONLY_PERSONA } },
        { id: 'agent-instructions', name: '@deepseek-ai/dsh-agent-instructions', config: { maxBytes: 65536 } },
        { id: 'time-context', name: '@deepseek-ai/dsh-time-context' },
        ...shellRows(),
        ...fileRows(),
        ...compactionRows(),
      ],
    },
  ]
}
