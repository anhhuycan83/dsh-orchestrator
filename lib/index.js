/**
 * Host half: declares the Orchestrator presets.
 *
 * The declaration is effect-scoped so an HMR reload releases the previous
 * registrations before re-declaring; a leaked registration would make the next
 * mount fail as a duplicate preset id.
 * @module dsh-orchestrator
 */
import { writeFile } from 'node:fs/promises'
import { Config as HostConfig } from './config-schema.js'
import { buildPresets } from './preset.js'
import { PRESETS } from './config.js'
import { registeredTools } from './state.js'

/** Stable Loader identity. */
export const name = 'dsh-orchestrator'

/** Row configuration; the same shape the tool row accepts. */
export const Config = HostConfig

/** The preset registry must exist before this row activates. */
export const inject = ['agentPresets']

const OWN_PRESET_IDS = new Set(Object.values(PRESETS))

/**
 * Register every preset this package declares.
 * @param ctx - host context carrying `agentPresets`.
 * @param config - row configuration.
 */
export function apply(ctx, config) {
  const presets = buildPresets(config)

  ctx.effect(() => {
    const disposers = []
    let cancelled = false
    let settled = 0

    for (const preset of presets) {
      ctx.agentPresets.register(preset).then(
        (dispose) => {
          if (cancelled) {
            void dispose()
            return
          }
          disposers.push(dispose)
          ctx.logger?.info?.(`dsh-orchestrator: registered preset "${preset.id}"`)
          settled += 1
          if (settled === presets.length) scheduleDiagnostics(ctx)
        },
        (error) => {
          // A refused definition keeps the roster honest: the registry reports
          // the failure as `broken` for the presets it accepted, and this log
          // names the one it did not.
          ctx.logger?.warn?.(`dsh-orchestrator: preset "${preset.id}" was refused: ${String(error?.message ?? error)}`)
          settled += 1
          if (settled === presets.length) scheduleDiagnostics(ctx)
        },
      )
    }

    return async () => {
      cancelled = true
      await Promise.allSettled(disposers.map((dispose) => dispose()))
    }
  }, 'dsh-orchestrator: presets')
}

/**
 * Write a preset diagnostic when `DSH_ORCHESTRATOR_DIAG` names a file.
 *
 * The registry reports a composition failure as `broken` instead of throwing,
 * so an install check needs to read the roster and the mounted row states back
 * out. This runs only when the variable is set; nothing is written otherwise.
 * @param ctx - host context carrying `agentPresets`.
 */
function scheduleDiagnostics(ctx) {
  const path = process.env.DSH_ORCHESTRATOR_DIAG
  if (!path) return
  const timer = setTimeout(() => {
    void (async () => {
      const report = { generatedAt: new Date().toISOString(), presets: [], compositions: [], tools: [...registeredTools], error: undefined }
      try {
        const roster = await ctx.agentPresets.list()
        report.presets = (roster ?? []).filter((entry) => OWN_PRESET_IDS.has(entry.id))
        const inventory = await ctx.agentPresets.compositionInventory?.()
        report.compositions = (inventory ?? []).filter((entry) => OWN_PRESET_IDS.has(entry.id))
      } catch (error) {
        report.error = String(error?.message ?? error)
      }
      try {
        await writeFile(path, JSON.stringify(report, null, 2), 'utf8')
      } catch (error) {
        ctx.logger?.warn?.(`dsh-orchestrator: diagnostics could not be written to ${path}: ${String(error?.message ?? error)}`)
      }
    })()
  }, 4000)
  timer.unref?.()
}
