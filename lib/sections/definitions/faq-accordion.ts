import { z } from "zod"

import { listField, styleFields, textField, textareaField } from "../fields"
import type { SectionDefinition } from "../types"

const schema = z.object({
  heading: z.string().max(120),
  subheading: z.string().max(300),
  items: z
    .array(
      z.object({
        question: z.string().max(200),
        answer: z.string().max(1000),
      })
    )
    .max(20),
  background: z.enum(["default", "muted", "accent"]),
  spacing: z.enum(["compact", "normal", "roomy"]),
})

export type FaqAccordionProps = z.infer<typeof schema>

export const faqAccordion: SectionDefinition<FaqAccordionProps> = {
  component: "faq",
  variant: "accordion",
  version: 1,
  name: "FAQ",
  description: "Common questions, collapsed until opened.",
  category: "FAQ",
  tags: ["faq", "questions", "support"],
  status: "PUBLISHED",
  fields: [
    textField("heading", "Heading", {
      placeholder: "Questions, answered",
      maxLength: 120,
    }),
    textareaField("subheading", "Supporting text", { maxLength: 300 }),
    listField(
      "items",
      "Questions",
      [
        textField("question", "Question", {
          placeholder: "How long does shipping take?",
          required: true,
          maxLength: 200,
        }),
        textareaField("answer", "Answer", {
          required: true,
          maxLength: 1000,
        }),
      ],
      { itemLabel: "Question", maxItems: 20 }
    ),
    ...styleFields({ background: true, spacing: true }),
  ],
  schema,
  defaults: {
    heading: "Questions, answered",
    subheading: "",
    items: [
      {
        question: "How long does shipping take?",
        answer: "Two to four working days, and it is free.",
      },
      {
        question: "Can I return it?",
        answer: "Within thirty days, for a full refund.",
      },
    ],
    background: "default",
    spacing: "normal",
  },
}
