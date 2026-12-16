/**
 * Host half: declares the Orchestrator presets.
 *
 * The declaration is effect-scoped so an HMR reload releases the previous
 * registrations before re-declaring; a leaked registration would make the next
 * mount fail as a duplicate preset id.
 * @module dsh-orchestrator
 */
import { Config as HostConfig } from './config-schema.js'
import { buildPresets } from './preset.js'

/** Stable Loader identity. */
export const name = 'dsh-orchestrator'

/** Row configuration; the same shape the tool row accepts. */
export const Config = HostConfig

/** The preset registry must exist before this row activates. */
export const inject = ['agentPresets']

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

    for (const preset of presets) {
      ctx.agentPresets.register(preset).then(
        (dispose) => {
          if (cancelled) {
            void dispose()
            return
          }
          disposers.push(dispose)
          ctx.logger?.info?.(`dsh-orchestrator: registered preset "${preset.id}"`)
        },
        (error) => {
          // A refused definition keeps the roster honest: the registry reports
          // the failure as `broken` for the presets it accepted, and this log
          // names the one it did not.
          ctx.logger?.warn?.(`dsh-orchestrator: preset "${preset.id}" was refused: ${String(error?.message ?? error)}`)
        },
      )
    }

    return async () => {
      cancelled = true
      await Promise.allSettled(disposers.map((dispose) => dispose()))
    }
  }, 'dsh-orchestrator: presets')
}
