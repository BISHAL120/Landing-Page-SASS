import { callToActionBanner } from "./definitions/call-to-action-banner"
import { checkoutForm } from "./definitions/checkout-form"
import { faqAccordion } from "./definitions/faq-accordion"
import { featuresGrid } from "./definitions/features-grid"
import { flashSale } from "./definitions/flash-sale"
import { footerSimple } from "./definitions/footer-simple"
import { galleryGrid } from "./definitions/gallery-grid"
import { heroCentered } from "./definitions/hero-centered"
import { heroSplit } from "./definitions/hero-split"
import { productDetails } from "./definitions/product-details"
import { testimonialsGrid } from "./definitions/testimonials-grid"
import {
  SECTION_CATEGORY_LABELS,
  SECTION_CATEGORY_ORDER,
  sectionKey,
  type AnySectionDefinition,
  type SectionCategory,
} from "./types"

/**
 * The compiled section registry.
 *
 * Adding a section is one definition file plus one line here plus its renderer
 * in components/storefront/renderers.tsx. tests/sections/registry.ts fails if
 * the two lists disagree, which is the failure this arrangement is most likely
 * to produce.
 *
 * Order matters only for how the picker lists sections; the category grouping
 * below re-sorts by SECTION_CATEGORY_ORDER anyway.
 */
export const SECTION_DEFINITIONS: readonly AnySectionDefinition[] = [
  heroSplit,
  heroCentered,
  productDetails,
  galleryGrid,
  featuresGrid,
  testimonialsGrid,
  faqAccordion,
  flashSale,
  callToActionBanner,
  checkoutForm,
  footerSimple,
]

const BY_KEY = new Map<string, AnySectionDefinition>(
  SECTION_DEFINITIONS.map((definition) => [
    sectionKey(definition.component, definition.variant, definition.version),
    definition,
  ])
)

/**
 * Resolves a section instance's key.
 *
 * Returns null for anything not compiled into this build, which is the case the
 * renderer treats as "skip". A published page can name a variant that was
 * removed, or a draft can name one that never existed; both are survivable.
 */
export function getSectionDefinition(
  component: string,
  variant: string,
  version: number
): AnySectionDefinition | null {
  return BY_KEY.get(sectionKey(component, variant, version)) ?? null
}

/**
 * Sections a merchant may insert.
 *
 * Deprecated variants still render for pages already using them but are not
 * offered for new ones; retired variants are not returned at all.
 */
export function listSections(): AnySectionDefinition[] {
  return SECTION_DEFINITIONS.filter(
    (definition) => definition.status === "PUBLISHED"
  )
}

export type CategoryGroup = {
  category: SectionCategory
  label: string
  sections: AnySectionDefinition[]
}

/** Sections grouped for the picker, in a stable presentation order. */
export function sectionsByCategory(): CategoryGroup[] {
  const available = listSections()

  return SECTION_CATEGORY_ORDER.map((category) => ({
    category,
    label: SECTION_CATEGORY_LABELS[category],
    sections: available.filter(
      (definition) => definition.category === category
    ),
  })).filter((group) => group.sections.length > 0)
}
