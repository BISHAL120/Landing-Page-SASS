import { getSectionDefinition, SECTION_DEFINITIONS } from "@/lib/sections/registry"
import { sectionKey } from "@/lib/sections/types"

/**
 * The bridge between the compiled section registry and the catalogue tables.
 *
 * The registry is code and the catalogue is data, and neither can read the
 * other: SQL cannot list compiled components, and a page cannot query a table
 * for what this build renders. This module is the one place that maps between
 * them, so a change to the shape of either side has a single file to change.
 *
 * The grouping is one catalogue item per **(component, variant)** pair, with
 * `marketplace_variants` holding its versions. The entitlement function treats
 * ownership of any variant of an item as ownership of the whole item, which is
 * what keeps a v1 -> v2 release from un-owning a paying workspace. Grouping by
 * component instead would make owning hero/split grant hero/centered.
 */

/** Catalogue slug for a section. Derived so it cannot drift from the keys. */
export function itemSlugFor(component: string, variant: string): string {
  return `${component}-${variant}`
}

/**
 * The display name the current build gives a variant.
 *
 * Presentation is code-owned: a section renamed in the registry reads as the new
 * name everywhere without a sync or an operator edit. Null means this build does
 * not have the variant — a retired or removed section, which the catalogue
 * screen reports as drift rather than hiding.
 */
export function registryNameFor(
  component: string,
  variant: string,
  version: number
): string | null {
  return getSectionDefinition(component, variant, version)?.name ?? null
}

/**
 * Every registry key this build can render, at any lifecycle.
 *
 * Used to tell whether a catalogue row still refers to code that exists — a
 * DEPRECATED variant is still a real entry, so it counts here.
 */
export function registryKeys(): string[] {
  return SECTION_DEFINITIONS.map((definition) =>
    sectionKey(definition.component, definition.variant, definition.version)
  )
}

/**
 * The keys the catalogue should offer: published definitions only.
 *
 * The registry carries a lifecycle of its own, and a DRAFT or RETIRED definition
 * is not something a merchant should be sold — `listSections()` filters the same
 * way for the picker.
 */
export function publishedRegistryKeys(): string[] {
  return SECTION_DEFINITIONS.filter(
    (definition) => definition.status === "PUBLISHED"
  ).map((definition) =>
    sectionKey(definition.component, definition.variant, definition.version)
  )
}

/**
 * One entry per compiled variant, shaped for `admin_sync_marketplace_catalog`.
 *
 * `sortOrder` follows registry order, so it is stable across runs and a new
 * section lands at the end rather than in the middle of the catalogue.
 */
export type CatalogSyncEntry = {
  itemSlug: string
  name: string
  description: string
  category: string
  tags: string[]
  sortOrder: number
  component: string
  variant: string
  version: number
}

/**
 * One entry per published compiled variant, shaped for
 * `admin_sync_marketplace_catalog`.
 *
 * `sortOrder` follows registry order, so it is stable across runs and a new
 * section lands at the end rather than in the middle of the catalogue.
 */
export function registryCatalogPayload(): CatalogSyncEntry[] {
  return SECTION_DEFINITIONS.filter(
    (definition) => definition.status === "PUBLISHED"
  ).map((definition, index) => ({
    itemSlug: itemSlugFor(definition.component, definition.variant),
    name: definition.name,
    description: definition.description,
    category: definition.category,
    tags: [...definition.tags],
    sortOrder: (index + 1) * 10,
    component: definition.component,
    variant: definition.variant,
    version: definition.version,
  }))
}
