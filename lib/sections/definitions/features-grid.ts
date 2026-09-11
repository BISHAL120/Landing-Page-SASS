import { z } from "zod"

import {
  listField,
  numberField,
  styleFields,
  textField,
  textareaField,
} from "../fields"
import type { SectionDefinition } from "../types"

const schema = z.object({
  heading: z.string().max(120),
  subheading: z.string().max(300),
  columns: z.number().int().min(2).max(3),
  items: z
    .array(
      z.object({
        title: z.string().max(80),
        description: z.string().max(300),
      })
    )
    .max(12),
  background: z.enum(["default", "muted", "accent"]),
  spacing: z.enum(["compact", "normal", "roomy"]),
})

export type FeaturesGridProps = z.infer<typeof schema>

export const featuresGrid: SectionDefinition<FeaturesGridProps> = {
  component: "features",
  variant: "grid",
  version: 1,
  name: "Benefits",
  description:
    "A grid of short benefits, each with a title and a line of detail.",
  category: "FEATURES",
  tags: ["benefits", "features", "grid"],
  status: "PUBLISHED",
  fields: [
    textField("heading", "Heading", {
      placeholder: "Why people choose it",
      maxLength: 120,
    }),
    textareaField("subheading", "Supporting text", { maxLength: 300 }),
    numberField("columns", "Columns", { min: 2, max: 3 }),
    listField(
      "items",
      "Benefits",
      [
        textField("title", "Title", {
          placeholder: "Forty-hour battery",
          required: true,
          maxLength: 80,
        }),
        textareaField("description", "Description", {
          placeholder: "A week of listening on one charge.",
          maxLength: 300,
        }),
      ],
      { itemLabel: "Benefit", maxItems: 12 }
    ),
    ...styleFields({ background: true, spacing: true }),
  ],
  schema,
  defaults: {
    heading: "Why people choose it",
    subheading: "",
    columns: 3,
    items: [
      {
        title: "Forty-hour battery",
        description: "A week of listening on a single charge.",
      },
      {
        title: "Active noise cancelling",
        description: "Two microphones per ear, tuned for low frequencies.",
      },
      {
        title: "Free returns",
        description: "Thirty days, no questions asked.",
      },
    ],
    background: "default",
    spacing: "normal",
  },
}
