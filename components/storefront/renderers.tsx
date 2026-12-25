"use client"

import type { ComponentType } from "react"

import { sectionKey } from "@/lib/sections/types"
import type { RendererKey } from "@/lib/sections/renderer-keys"

import { CallToActionBannerSection } from "./sections/call-to-action-banner"
import { CheckoutFormSection } from "./sections/checkout-form"
import { FaqAccordionSection } from "./sections/faq-accordion"
import { FeaturesGridSection } from "./sections/features-grid"
import { FlashSaleSection } from "./sections/flash-sale"
import { FooterSimpleSection } from "./sections/footer-simple"
import { GalleryGridSection } from "./sections/gallery-grid"
import { HeroCenteredSection } from "./sections/hero-centered"
import { HeroSplitSection } from "./sections/hero-split"
import { ProductDetailsSection } from "./sections/product-details"
import { TestimonialsGridSection } from "./sections/testimonials-grid"

/**
 * Registry key to React component.
 *
 * Kept separate from lib/sections/registry.ts because the registry is domain
 * data — the storefront page, the editor and the server actions all read it —
 * while this is UI, and the dependency direction runs one way.
 *
 * The two lists are kept in step by tests/sections/registry.ts, which fails when
 * a registry entry has no renderer or a renderer has no entry. That is the
 * mistake this arrangement is most likely to produce, and it would otherwise
 * show up as a section that silently renders nothing.
 */

/**
 * A section renderer.
 *
 * `props` is loosely typed because the map is heterogeneous: each entry wants a
 * different shape, and which shape is only known after the entry's definition
 * has parsed the stored props. SectionRenderer does that parse immediately
 * before rendering, so the props reaching a component have been validated even
 * though the type system cannot express it here.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type SectionRendererComponent = ComponentType<{ props: any }>

/**
 * Typed by RendererKey, so a key listed in RENDERER_KEYS without a component
 * here — or a component for a key that is not listed — fails the build. The
 * registry test covers the other direction, that these keys match the
 * definitions.
 */
export const SECTION_RENDERERS: Record<RendererKey, SectionRendererComponent> =
  {
    [sectionKey("hero", "split", 1)]: HeroSplitSection,
    [sectionKey("hero", "centered", 1)]: HeroCenteredSection,
    [sectionKey("product-details", "standard", 1)]: ProductDetailsSection,
    [sectionKey("gallery", "grid", 1)]: GalleryGridSection,
    [sectionKey("features", "grid", 1)]: FeaturesGridSection,
    [sectionKey("testimonials", "grid", 1)]: TestimonialsGridSection,
    [sectionKey("faq", "accordion", 1)]: FaqAccordionSection,
    [sectionKey("flash-sale", "countdown", 1)]: FlashSaleSection,
    [sectionKey("call-to-action", "banner", 1)]: CallToActionBannerSection,
    [sectionKey("checkout", "form", 1)]: CheckoutFormSection,
    [sectionKey("footer", "simple", 1)]: FooterSimpleSection,
  }

/**
 * Looks up a renderer by registry key.
 *
 * The cast is confined to this one function. What it relies on — that this map
 * and the registry name exactly the same variants — is enforced at compile time
 * by the `Record<RendererKey, …>` type above and at test time by
 * tests/sections/registry.ts. Without that pair, this would be a real hole.
 */
export function getSectionRenderer(
  key: string
): SectionRendererComponent | null {
  return SECTION_RENDERERS[key as RendererKey] ?? null
}
