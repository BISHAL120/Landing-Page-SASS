import { z } from "zod"

import { linkSchema } from "@/lib/sections/urls"

import { styleFields, textField, textareaField, urlField } from "../fields"
import type { SectionDefinition } from "../types"

const schema = z.object({
  heading: z.string().max(120),
  description: z.string().max(300),
  ctaLabel: z.string().max(40),
  ctaHref: linkSchema,
  background: z.enum(["default", "muted", "accent"]),
  spacing: z.enum(["compact", "normal", "roomy"]),
})

export type CallToActionBannerProps = z.infer<typeof schema>

export const callToActionBanner: SectionDefinition<CallToActionBannerProps> = {
  component: "call-to-action",
  variant: "banner",
  version: 1,
  name: "Call to action",
  description: "A closing prompt with a single button.",
  category: "CTA",
  tags: ["cta", "button", "closing"],
  status: "PUBLISHED",
  fields: [
    textField("heading", "Heading", {
      placeholder: "Ready when you are",
      required: true,
      maxLength: 120,
    }),
    textareaField("description", "Supporting text", { maxLength: 300 }),
    textField("ctaLabel", "Button label", {
      placeholder: "Buy now",
      required: true,
      maxLength: 40,
    }),
    urlField("ctaHref", "Button link"),
    // No alignment control: a closing banner is centred by design, and a
    // descriptor for a prop the schema does not have would render a choice that
    // silently did nothing.
    ...styleFields({ background: true, spacing: true }),
  ],
  schema,
  defaults: {
    heading: "Ready when you are",
    description: "Order today and we will confirm delivery with you.",
    ctaLabel: "Buy now",
    ctaHref: "#checkout",
    background: "accent",
    spacing: "normal",
  },
}
