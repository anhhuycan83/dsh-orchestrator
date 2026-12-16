/**
 * Child-agent spawning for the three roles.
 *
 * Each role is a fresh child agent on its own preset composition, with its own
 * provider/model route. Delivery is `caller`: the result returns to this tool
 * instead of waking the parent model mid-run.
 * @module dsh-orchestrator/roles
 */

/**
 * Flatten a child's final assistant output into text.
 * @param output - content blocks from the child's last assistant message.
 * @returns the concatenated text blocks.
 */
export function textOf(output) {
  if (!Array.isArray(output)) return ''
  return output
    .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n')
    .trim()
}

/**
 * Run one role to completion and release its activation.
 * @param ctx - agent-scoped context carrying `subagents`.
 * @param options - role preset, route, prompt, schema, parent, cwd, and cancellation.
 * @returns the child's identity, stop reason, text, and structured value.
 */
export async function spawnRole(ctx, options) {
  const {
    preset,
    provider,
    model,
    effort,
    prompt,
    outputSchema,
    label,
    cwd,
    parent,
    signal,
    subagentProvider = 'spawn',
  } = options

  const runtime = ctx.subagents
  if (runtime === undefined) {
    throw new Error('orchestrator: the subagent service is unavailable in this composition')
  }
  if (runtime.getProvider(subagentProvider) === undefined) {
    const available = typeof runtime.list === 'function' ? runtime.list() : []
    throw new Error(
      `orchestrator: no subagent provider named "${subagentProvider}" is registered `
      + `(available: ${available.length > 0 ? available.join(', ') : 'none'}). `
      + 'Mount the in-process spawn provider (subagent-spawn-in-process) or change subagentProvider.',
    )
  }
  if (parent === undefined) {
    throw new Error('orchestrator: role spawns require the calling agent')
  }

  const request = {
    parent,
    prompt: [{ type: 'text', text: prompt }],
    signal,
  }
  if (cwd !== undefined) request.cwd = cwd
  if (label !== undefined) request.label = label
  if (preset !== undefined) request.agentPreset = preset
  const agentOptions = {}
  if (provider) agentOptions.provider = provider
  if (model) agentOptions.model = model
  if (effort) agentOptions.reasoningEffort = effort
  if (Object.keys(agentOptions).length > 0) request.agentOptions = agentOptions
  if (outputSchema !== undefined) request.outputSchema = outputSchema

  const activation = await runtime.startActivation({
    provider: subagentProvider,
    label: label ?? 'orchestrator role',
    request,
    signal,
    delivery: 'caller',
  })

  try {
    const result = await activation.result
    return {
      childId: activation.childId,
      stopReason: result.stopReason,
      diagnostic: result.diagnostic,
      text: textOf(result.output),
      structured: result.structured,
    }
  } finally {
    try {
      await activation.dispose?.()
    } catch {
      // Releasing a settled activation is best-effort; the result is already captured.
    }
  }
}
