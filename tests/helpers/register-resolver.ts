import { register } from "node:module"

/**
 * Installs the resolver that lets Node import application modules written with
 * bundler-style imports. Loaded with `--import`; see tests/helpers/resolve-hooks.ts.
 */
register("./resolve-hooks.ts", import.meta.url)
