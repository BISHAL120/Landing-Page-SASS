import { z } from "zod"

import { listField, styleFields, textField, textareaField } from "../fields"
import type { SectionDefinition } from "../types"

const schema = z.object({
  heading: z.string().max(120),
  items: z
    .array(
      z.object({
        quote: z.string().max(500),
        author: z.string().max(80),
        role: z.string().max(80),
      })
    )
    .max(12),
  background: z.enum(["default", "muted", "accent"]),
  spacing: z.enum(["compact", "normal", "roomy"]),
})

export type TestimonialsGridProps = z.infer<typeof schema>

export const testimonialsGrid: SectionDefinition<TestimonialsGridProps> = {
  component: "testimonials",
  variant: "grid",
  version: 1,
  name: "Testimonials",
  description: "Quotes from customers, in a grid.",
  category: "SOCIAL_PROOF",
  tags: ["testimonials", "reviews", "social proof"],
  status: "PUBLISHED",
  fields: [
    textField("heading", "Heading", {
      placeholder: "What customers say",
      maxLength: 120,
    }),
    listField(
      "items",
      "Quotes",
      [
        textareaField("quote", "Quote", {
          placeholder: "It disappeared on the first flight.",
          required: true,
          maxLength: 500,
        }),
        textField("author", "Name", {
          placeholder: "R. Ahmed",
          required: true,
          maxLength: 80,
        }),
        textField("role", "Role or location", {
          placeholder: "Dhaka",
          maxLength: 80,
        }),
      ],
      { itemLabel: "Quote", maxItems: 12 }
    ),
    ...styleFields({ background: true, spacing: true }),
  ],
  schema,
  defaults: {
    heading: "What customers say",
    items: [
      {
        quote: "I stopped noticing the cabin noise entirely.",
        author: "R. Ahmed",
        role: "Dhaka",
      },
    ],
    background: "default",
    spacing: "normal",
  },
}
