import { sectionKey } from "./types"

/**
 * The section variants this build can actually render.
 *
 * Declared here, separately from the renderer map itself, because the map lives
 * in a `.tsx` module and this list is what `tests/sections/registry.ts` compares
 * against the registry. Keeping it a plain TypeScript module lets that test run
 * without a JSX runtime.
 *
 * Two things keep it honest:
 *
 * - `components/storefront/renderers.tsx` types its map as
 *   `Record<RendererKey, SectionRendererComponent>`, so omitting a renderer is a
 *   type error.
 * - The registry test asserts this list and the definitions in registry.ts name
 *   exactly the same variants, in both directions.
 *
 * This mirrors the plan's rule that registry keys must match compiled
 * application entries during publication administration.
 */
export const RENDERER_KEYS = [
  sectionKey("hero", "split", 1),
  sectionKey("hero", "centered", 1),
  sectionKey("product-details", "standard", 1),
  sectionKey("gallery", "grid", 1),
  sectionKey("features", "grid", 1),
  sectionKey("testimonials", "grid", 1),
  sectionKey("faq", "accordion", 1),
  sectionKey("flash-sale", "countdown", 1),
  sectionKey("call-to-action", "banner", 1),
  sectionKey("checkout", "form", 1),
  sectionKey("footer", "simple", 1),
] as const

export type RendererKey = (typeof RENDERER_KEYS)[number]
