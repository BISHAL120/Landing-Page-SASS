import { z } from "zod"

import { linkSchema } from "@/lib/sections/urls"

import {
  imageField,
  styleFields,
  textField,
  textareaField,
  urlField,
} from "../fields"
import type { SectionDefinition } from "../types"

const schema = z.object({
  eyebrow: z.string().max(60),
  heading: z.string().max(120),
  subheading: z.string().max(300),
  primaryCtaLabel: z.string().max(40),
  primaryCtaHref: linkSchema,
  imageStoragePath: z.string().max(512),
  imageAlt: z.string().max(200),
  background: z.enum(["default", "muted", "accent"]),
  spacing: z.enum(["compact", "normal", "roomy"]),
})

export type HeroSplitProps = z.infer<typeof schema>

export const heroSplit: SectionDefinition<HeroSplitProps> = {
  component: "hero",
  variant: "split",
  version: 1,
  name: "Hero — split",
  description: "Product image beside your headline and call to action.",
  category: "HERO",
  tags: ["hero", "headline", "above the fold"],
  status: "PUBLISHED",
  fields: [
    textField("eyebrow", "Eyebrow", {
      help: "A short label above the headline.",
      placeholder: "New for autumn",
      maxLength: 60,
    }),
    textField("heading", "Headline", {
      placeholder: "Sound that disappears",
      required: true,
      maxLength: 120,
    }),
    textareaField("subheading", "Supporting text", { maxLength: 300 }),
    textField("primaryCtaLabel", "Button label", {
      placeholder: "Buy now",
      required: true,
      maxLength: 40,
    }),
    urlField("primaryCtaHref", "Button link"),
    imageField("imageStoragePath", "Image"),
    textField("imageAlt", "Image description", {
      help: "Read aloud by screen readers, and used by search engines.",
      maxLength: 200,
    }),
    ...styleFields({ background: true, spacing: true }),
  ],
  schema,
  defaults: {
    eyebrow: "",
    heading: "A clear product promise",
    subheading: "One sentence on what it does and who it is for.",
    primaryCtaLabel: "Buy now",
    primaryCtaHref: "#checkout",
    imageStoragePath: "",
    imageAlt: "",
    background: "default",
    spacing: "normal",
  },
}
