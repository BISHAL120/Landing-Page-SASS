import { getSectionDefinition } from "./registry"
import {
  PAGE_SCHEMA_VERSION,
  type PageDocument,
  type SectionInstance,
} from "./types"

/**
 * The layout a merchant gets from "Start with a template".
 *
 * Built from registry defaults rather than a stored literal, so the template
 * cannot drift out of step with the schemas that validate it. A section that is
 * missing or renamed is skipped rather than producing a broken document.
 *
 * Applied on request from the editor, never automatically: a new store's draft
 * is empty, and filling it in is the merchant's decision.
 */

function instance(
  component: string,
  variant: string,
  version: number,
  instanceId: string,
  overrides: Record<string, unknown> = {}
): SectionInstance | null {
  const definition = getSectionDefinition(component, variant, version)

  if (!definition) {
    return null
  }

  return {
    instanceId,
    component,
    variant,
    version,
    props: {
      ...(definition.defaults as Record<string, unknown>),
      ...overrides,
    },
  }
}

/** The order a single-product landing page usually reads in. */
export function createStarterDocument(): PageDocument {
  const draft = [
    instance("hero", "split", 1, "starter-hero"),
    instance("product-details", "standard", 1, "starter-product"),
    instance("gallery", "grid", 1, "starter-gallery"),
    instance("features", "grid", 1, "starter-features"),
    instance("testimonials", "grid", 1, "starter-testimonials"),
    instance("faq", "accordion", 1, "starter-faq"),
    // Before the call to action rather than after it: a page that ends with
    // "buy now" and no way to buy is the one mistake a template must not make.
    instance("checkout", "form", 1, "starter-checkout"),
    instance("call-to-action", "banner", 1, "starter-cta"),
    instance("footer", "simple", 1, "starter-footer"),
  ].filter((entry): entry is SectionInstance => entry !== null)

  return {
    schemaVersion: PAGE_SCHEMA_VERSION,
    sections: draft,
  }
}

export function createEmptyDocument(): PageDocument {
  return { schemaVersion: PAGE_SCHEMA_VERSION, sections: [] }
}

/**
 * A fresh instance of one section, for the picker.
 *
 * The id is random rather than derived from the component, because a page may
 * hold the same section twice and the two must not share an identity.
 */
export function createInstance(
  component: string,
  variant: string,
  version: number
): SectionInstance | null {
  const definition = getSectionDefinition(component, variant, version)

  if (!definition) {
    return null
  }

  return {
    instanceId: `sec_${crypto.randomUUID().slice(0, 8)}`,
    component,
    variant,
    version,
    props: { ...(definition.defaults as Record<string, unknown>) },
  }
}
