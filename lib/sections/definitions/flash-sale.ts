import { z } from "zod"

import { linkSchema } from "@/lib/sections/urls"

import {
  datetimeField,
  styleFields,
  textField,
  textareaField,
  urlField,
} from "../fields"
import type { SectionDefinition } from "../types"

const schema = z.object({
  headline: z.string().max(120),
  subheading: z.string().max(300),
  /** Asia/Dhaka wall-clock datetime, `YYYY-MM-DDTHH:mm`. */
  endsAt: z.string().max(32),
  ctaLabel: z.string().max(40),
  ctaHref: linkSchema,
  background: z.enum(["default", "muted", "accent"]),
  spacing: z.enum(["compact", "normal", "roomy"]),
})

export type FlashSaleProps = z.infer<typeof schema>

export const flashSale: SectionDefinition<FlashSaleProps> = {
  component: "flash-sale",
  variant: "countdown",
  version: 1,
  name: "Flash sale — countdown",
  description:
    "A limited-time offer with a live countdown and a button to the order form.",
  category: "CTA",
  tags: ["offer", "countdown", "flash-sale", "sale", "urgent"],
  status: "PUBLISHED",
  fields: [
    textField("headline", "Headline", {
      placeholder: "Eid flash sale",
      required: true,
      maxLength: 120,
    }),
    textareaField("subheading", "Supporting text", {
      placeholder: "Order before the timer runs out.",
      maxLength: 300,
    }),
    datetimeField("endsAt", "Ends at (Asia/Dhaka)", {
      help: "Bangladesh time. Once this moment passes, the countdown is replaced by an ended message.",
      required: true,
    }),
    textField("ctaLabel", "Button label", {
      placeholder: "Order now",
      required: true,
      maxLength: 40,
    }),
    urlField("ctaHref", "Button link"),
    ...styleFields({ background: true, spacing: true }),
  ],
  schema,
  defaults: {
    headline: "Limited-time offer",
    subheading: "Order before the timer runs out.",
    endsAt: "",
    ctaLabel: "Order now",
    ctaHref: "#checkout",
    background: "accent",
    spacing: "normal",
  },
}
