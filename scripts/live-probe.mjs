/**
 * Live end-to-end probe — a throwaway host row for verification only.
 *
 * Boots inside a real profile, creates one Agent bound to the Orchestrator
 * preset, sends one task, waits for a completed turn (children included), and
 * writes a JSON verdict to `outPath`. It never ships in the package (`files`
 * excludes `test/`); it exists so a maintainer can prove the tool works against
 * the real Codex and CommandCode providers without opening the browser UI.
 *
 * Usage: copy beside the profile's `package.json`, add a `--patch` overlay row
 * naming `./live-probe.mjs`, and boot a spare port.
 * @module dsh-orchestrator/live-probe
 */
import { writeFile } from 'node:fs/promises'
import z from '@deepseek-ai/schemastery'
import { createUserMessage } from '@deepseek-ai/dsh-llm'

export const name = 'orchestrator-live-probe'

export const inject = ['agents', 'agentPresets', 'sessions', 'subagents', 'fs', 'llm']

export const Config = z.object({
  task: z.string().required(),
  outPath: z.string().required(),
  preset: z.string().default('orchestrator'),
  cwd: z.string().default(''),
  timeoutMs: z.number().default(1500000),
  agentProvider: z.string().default(''),
  agentModel: z.string().default(''),
})

export function apply(ctx, config) {
  // Let the Host tree settle before creating a Session-bound Agent.
  const timer = setTimeout(() => {
    void run(ctx, config)
  }, 5000)
  timer.unref?.()
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function run(ctx, config) {
  const report = {
    startedAt: new Date().toISOString(),
    preset: config.preset,
    ok: false,
    turns: 0,
    toolCalls: [],
    assistants: [],
    eventTypes: {},
  }
  try {
    const cwd = config.cwd.length > 0
      ? config.cwd
      : ctx.fs.processPath(await ctx.fs.resolve('.'))
    report.cwd = cwd
    report.sessionId = `session-orchprobe-${Date.now()}`

    // Publish the registered provider routes before touching a model, so a
    // wrong route can be corrected without waiting for a full run.
    try {
      const providers = (ctx.llm?.listProviders?.() ?? []).map((info) => info?.id ?? info?.provider ?? info?.name).filter(Boolean)
      report.providers = providers
      report.models = {}
      for (const provider of providers) {
        try {
          report.models[provider] = (await ctx.llm.listModels(provider)).map((info) => info?.id).filter(Boolean)
        } catch (error) {
          report.models[provider] = [`<error: ${String(error?.message ?? error)}>`]
        }
      }
      await writeFile(config.outPath, JSON.stringify(report, null, 2), 'utf8')
    } catch (error) {
      report.providersError = String(error?.message ?? error)
    }

    const agentOptions = {}
    if (config.agentProvider) agentOptions.provider = config.agentProvider
    if (config.agentModel) agentOptions.model = config.agentModel
    const sessionId = report.sessionId

    const handle = await ctx.agents.create({
      sessionId,
      meta: { cwd },
      ...(Object.keys(agentOptions).length > 0 ? { agentOptions } : {}),
      setup: async (agentCtx) => {
        await ctx.agentPresets.mount(agentCtx, config.preset)
      },
    })
    const agent = handle.agent
    report.agentOptions = agent.agentOptions ?? agentOptions
    await agent.whenIdle()

    let turnsEnded = 0
    ctx.on('session/event', (session, event) => {
      if (session !== agent.session) return
      report.eventTypes[event.type] = (report.eventTypes[event.type] ?? 0) + 1
      if (event.type === 'turn/end') turnsEnded += 1
      const blocks = event.data?.content ?? event.data?.message?.content
      if (Array.isArray(blocks)) {
        const text = blocks
          .filter((block) => block?.type === 'text' && typeof block.text === 'string')
          .map((block) => block.text)
          .join('\n')
          .trim()
        if (text.length > 0) report.assistants.push(text.slice(0, 6000))
      }
      const toolName = event.data?.name ?? event.data?.toolName ?? event.data?.tool?.name
      if (typeof toolName === 'string' && event.type.startsWith('tool')) {
        report.toolCalls.push({ type: event.type, name: toolName })
      }
    })
    ctx.on('agent/error', ({ agent: subject, error }) => {
      if (subject !== agent) return
      report.agentError = String(error?.message ?? error)
    })

    agent.followup(createUserMessage({
      content: [{ type: 'text', text: config.task }],
      source: { kind: 'user' },
    }))

    const deadline = Date.now() + config.timeoutMs
    let lastSeq = -1
    for (;;) {
      await sleep(1000)
      const joined = await ctx.subagents?.waitForChildren(agent)
      const seq = agent.session.seq
      const settled = !joined && agent.status === 'idle' && turnsEnded > 0 && seq === lastSeq
      lastSeq = seq
      if (settled) break
      if (Date.now() > deadline) {
        report.timedOut = true
        break
      }
    }
    report.turns = turnsEnded
    await ctx.sessions.flush(agent.session)
    report.status = agent.status
    report.seq = agent.session.seq
    report.ok = true
  } catch (error) {
    report.error = String(error?.stack ?? error)
  }
  report.finishedAt = new Date().toISOString()
  try {
    await writeFile(config.outPath, JSON.stringify(report, null, 2), 'utf8')
  } catch {
    // The caller polls for this file; a failed write is visible as an absent file.
  }
}
