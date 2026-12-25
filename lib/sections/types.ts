import type { z } from "zod"

/**
 * The section registry's vocabulary.
 *
 * A section is a compiled React component plus a schema for the content it
 * accepts. The registry maps stable `component/variant/version` keys to those
 * definitions, and both the editor and the storefront resolve sections through
 * it. Nothing from the database is ever trusted to name a component that does
 * not exist here.
 */

export type SectionCategory =
  | "HERO"
  | "PRODUCT"
  | "GALLERY"
  | "FEATURES"
  | "SOCIAL_PROOF"
  | "FAQ"
  | "CTA"
  | "CHECKOUT"
  | "FOOTER"

export const SECTION_CATEGORY_LABELS: Record<SectionCategory, string> = {
  HERO: "Hero",
  PRODUCT: "Product",
  GALLERY: "Gallery",
  FEATURES: "Benefits",
  SOCIAL_PROOF: "Social proof",
  FAQ: "FAQ",
  CTA: "Call to action",
  CHECKOUT: "Checkout",
  FOOTER: "Footer",
}

export const SECTION_CATEGORY_ORDER: SectionCategory[] = [
  "HERO",
  "PRODUCT",
  "GALLERY",
  "FEATURES",
  "SOCIAL_PROOF",
  "FAQ",
  "CTA",
  "CHECKOUT",
  "FOOTER",
]

/** Lifecycle, per requirement 12.3. */
export type SectionLifecycle = "DRAFT" | "PUBLISHED" | "DEPRECATED" | "RETIRED"

/**
 * Closed styling sets.
 *
 * A section exposes choices, never freeform styling — no colours, no class
 * names, no CSS. That is what keeps a merchant's page inside the design system
 * and keeps the renderer free of anything that needs sanitising.
 */
export type SectionAlignment = "left" | "center"
export type SectionBackground = "default" | "muted" | "accent"
export type SectionSpacing = "compact" | "normal" | "roomy"

export const ALIGNMENT_OPTIONS = [
  { value: "left", label: "Left" },
  { value: "center", label: "Centred" },
] as const

export const BACKGROUND_OPTIONS = [
  { value: "default", label: "Default" },
  { value: "muted", label: "Muted" },
  { value: "accent", label: "Accent" },
] as const

export const SPACING_OPTIONS = [
  { value: "compact", label: "Compact" },
  { value: "normal", label: "Normal" },
  { value: "roomy", label: "Roomy" },
] as const

// ---------------------------------------------------------------------------
// Editable fields
// ---------------------------------------------------------------------------

export type FieldKind =
  | "text"
  | "textarea"
  | "url"
  | "select"
  | "switch"
  | "number"
  | "datetime"
  | "image"
  | "list"

export type FieldDescriptor = {
  name: string
  label: string
  kind: FieldKind
  help?: string
  placeholder?: string
  /** Blocks publishing while empty. See the note on validate.ts. */
  required?: boolean
  maxLength?: number
  /** `select` only. */
  options?: readonly { value: string; label: string }[]
  /** `number` only. */
  min?: number
  max?: number
  /** `list` only. */
  itemFields?: FieldDescriptor[]
  /** `list` only: how to title each row in the editor. */
  itemLabel?: string
  /** `list` only: how many rows are allowed. */
  maxItems?: number
}

// ---------------------------------------------------------------------------
// Definitions
// ---------------------------------------------------------------------------

/**
 * One implemented section variant.
 *
 * `Props` is inferred from `schema`, so a definition cannot declare defaults
 * that disagree with its own validator.
 */
export type SectionDefinition<Props = unknown> = {
  /** Stable key. Renaming one breaks every published page that uses it. */
  component: string
  variant: string
  version: number
  name: string
  description: string
  category: SectionCategory
  tags: string[]
  status: SectionLifecycle
  fields: FieldDescriptor[]
  schema: z.ZodType<Props>
  defaults: Props
}

/**
 * A definition with its props type erased, which is what the registry stores.
 * The specific props type is recovered at the render boundary by parsing with
 * `schema`, so nothing is lost — see components/storefront/section-renderer.tsx.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnySectionDefinition = SectionDefinition<any>

// ---------------------------------------------------------------------------
// The document
// ---------------------------------------------------------------------------

/**
 * The stored page format.
 *
 * `schemaVersion` exists so a future change to this shape can be migrated
 * deliberately rather than guessed at. Bumping it means writing a migration
 * that old revisions can be read through.
 */
export const PAGE_SCHEMA_VERSION = 1

/** Matches the `page_drafts_section_count` constraint in the database. */
export const MAX_SECTIONS = 100

export type SectionInstance = {
  /** Stable for the life of the instance, so reordering does not remount it. */
  instanceId: string
  component: string
  variant: string
  version: number
  props: Record<string, unknown>
}

export type PageDocument = {
  schemaVersion: number
  sections: SectionInstance[]
}

/**
 * The identity of a section variant.
 *
 * Return type is a template literal so a key written here is a literal type. That
 * is what lets the renderer map be typed as `Record<RendererKey, ...>`, making a
 * missing renderer a compile error rather than a section that silently renders
 * nothing.
 */
export function sectionKey<
  C extends string,
  V extends string,
  N extends number,
>(component: C, variant: V, version: N): `${C}/${V}@${N}` {
  return `${component}/${variant}@${version}`
}
