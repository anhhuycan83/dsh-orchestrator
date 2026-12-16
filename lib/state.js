/**
 * Cross-module install state.
 *
 * The host row and the agent-scoped tool row are two different modules of the
 * same package, so a single module-level record is how the preset diagnostic
 * reports which tools the preset actually registered.
 * @module dsh-orchestrator/state
 */

/** Names registered through `ctx.tools` by the preset's tool rows. */
export const registeredTools = new Set()
