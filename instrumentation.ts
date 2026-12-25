/**
 * Next.js instrumentation hook.
 *
 * Registers the process shutdown handlers for the Node/VPS server. Kept out of
 * the Edge runtime: `lib/deploy/shutdown` imports the `pg` pool, which only
 * exists in the Node runtime.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") {
    return
  }

  const { registerShutdownHandlers } = await import("./lib/deploy/shutdown")
  registerShutdownHandlers()
}
