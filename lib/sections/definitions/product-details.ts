import { z } from "zod"

import { linkSchema } from "@/lib/sections/urls"

import {
  styleFields,
  switchField,
  textField,
  urlField,
} from "../fields"
import type { SectionDefinition } from "../types"

/**
 * Reads the store's own product rather than duplicating it in props.
 *
 * A merchant edits price, stock and description in one place; a copy here would
 * go stale the moment they changed the product, and a storefront showing an old
 * price is worse than showing none.
 */
const schema = z.object({
  heading: z.string().max(120),
  showPrice: z.boolean(),
  showCompareAtPrice: z.boolean(),
  showAvailability: z.boolean(),
  showDescription: z.boolean(),
  ctaLabel: z.string().max(40),
  ctaHref: linkSchema,
  background: z.enum(["default", "muted", "accent"]),
  spacing: z.enum(["compact", "normal", "roomy"]),
})

export type ProductDetailsProps = z.infer<typeof schema>

export const productDetails: SectionDefinition<ProductDetailsProps> = {
  component: "product-details",
  variant: "standard",
  version: 1,
  name: "Product details",
  description:
    "Name, price, availability and description, read live from your product.",
  category: "PRODUCT",
  tags: ["product", "price", "details"],
  status: "PUBLISHED",
  fields: [
    textField("heading", "Heading", {
      help: "Leave blank to use the product name.",
      maxLength: 120,
    }),
    switchField("showPrice", "Show price"),
    switchField("showCompareAtPrice", "Show compare-at price", {
      help: "Displays the higher price struck through, when one is set.",
    }),
    switchField("showAvailability", "Show availability"),
    switchField("showDescription", "Show description"),
    textField("ctaLabel", "Button label", {
      placeholder: "Buy now",
      required: true,
      maxLength: 40,
    }),
    urlField("ctaHref", "Button link"),
    ...styleFields({ background: true, spacing: true }),
  ],
  schema,
  defaults: {
    heading: "",
    showPrice: true,
    showCompareAtPrice: true,
    showAvailability: true,
    showDescription: true,
    ctaLabel: "Buy now",
    ctaHref: "/checkout",
    background: "muted",
    spacing: "normal",
  },
}
