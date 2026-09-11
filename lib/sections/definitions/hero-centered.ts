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
  alignment: z.enum(["left", "center"]),
  background: z.enum(["default", "muted", "accent"]),
  spacing: z.enum(["compact", "normal", "roomy"]),
})

export type HeroCenteredProps = z.infer<typeof schema>

export const heroCentered: SectionDefinition<HeroCenteredProps> = {
  component: "hero",
  variant: "centered",
  version: 1,
  name: "Hero — centred",
  description: "Headline and button centred, with an optional image below.",
  category: "HERO",
  tags: ["hero", "headline", "centred"],
  status: "PUBLISHED",
  fields: [
    textField("eyebrow", "Eyebrow", { maxLength: 60 }),
    textField("heading", "Headline", {
      placeholder: "Built for the way you listen",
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
    textField("imageAlt", "Image description", { maxLength: 200 }),
    ...styleFields({ alignment: true, background: true, spacing: true }),
  ],
  schema,
  defaults: {
    eyebrow: "",
    heading: "A clear product promise",
    subheading: "One sentence on what it does and who it is for.",
    primaryCtaLabel: "Buy now",
    primaryCtaHref: "/checkout",
    imageStoragePath: "",
    imageAlt: "",
    alignment: "center",
    background: "default",
    spacing: "normal",
  },
}
