import { existsSync } from "node:fs"
import { fileURLToPath } from "node:url"

/**
 * Minimal shapes for the resolver hook.
 *
 * Declared locally rather than imported from `node:module`, whose hook types are
 * still settling, and kept narrow so a mistake in this file is a type error
 * instead of a silently ignored hook.
 */
type ResolveContext = {
  parentURL?: string
  conditions?: string[]
}

type NextResolve = (
  specifier: string,
  context: ResolveContext
) => Promise<unknown>

/** The project root, which `@/` maps onto (see tsconfig.json paths). */
const PROJECT_ROOT = new URL("../../", import.meta.url)

/**
 * Resolves Node imports the way the application writes them.
 *
 * Two bundler conveniences need absorbing:
 *
 * - Extensionless relative imports (`./types`), because the app relies on
 *   Next.js resolving them and Node's ESM resolver does not.
 * - The `@/` alias for the project root, which a module deep in `lib/` uses
 *   without knowing who is importing it.
 *
 * Everything else passes straight through, so package imports and explicit
 * paths are untouched.
 */
export async function resolve(
  specifier: string,
  context: ResolveContext,
  nextResolve: NextResolve
): Promise<unknown> {
  const isExtensionlessRelative =
    specifier.startsWith(".") && !/\.[cm]?[jt]sx?$/.test(specifier)

  if (isExtensionlessRelative && context.parentURL) {
    const base = new URL(specifier, context.parentURL)

    for (const candidate of [`${base.href}.ts`, `${base.href}/index.ts`]) {
      if (existsSync(fileURLToPath(candidate))) {
        return nextResolve(candidate, context)
      }
    }
  }

  if (specifier.startsWith("@/")) {
    const base = new URL(specifier.slice(2), PROJECT_ROOT)

    for (const candidate of [
      `${base.href}.ts`,
      `${base.href}.tsx`,
      `${base.href}/index.ts`,
    ]) {
      if (existsSync(fileURLToPath(candidate))) {
        return nextResolve(candidate, context)
      }
    }
  }

  return nextResolve(specifier, context)
}
