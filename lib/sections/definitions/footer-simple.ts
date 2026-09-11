import { z } from "zod"

import { linkSchema } from "@/lib/sections/urls"

import {
  listField,
  styleFields,
  switchField,
  textField,
  urlField,
} from "../fields"
import type { SectionDefinition } from "../types"

/**
 * Contact details come from the store's settings, not from props, so they stay
 * correct when the merchant changes them in one place.
 */
const schema = z.object({
  showContactEmail: z.boolean(),
  showSupportLink: z.boolean(),
  copyright: z.string().max(200),
  links: z
    .array(
      z.object({
        label: z.string().max(40),
        href: linkSchema,
      })
    )
    .max(6),
  background: z.enum(["default", "muted", "accent"]),
  spacing: z.enum(["compact", "normal", "roomy"]),
})

export type FooterSimpleProps = z.infer<typeof schema>

export const footerSimple: SectionDefinition<FooterSimpleProps> = {
  component: "footer",
  variant: "simple",
  version: 1,
  name: "Footer",
  description: "Contact details, a short link list and a copyright line.",
  category: "FOOTER",
  tags: ["footer", "contact", "legal"],
  status: "PUBLISHED",
  fields: [
    switchField("showContactEmail", "Show contact email", {
      help: "Uses the address from this store's settings.",
    }),
    switchField("showSupportLink", "Show support link"),
    textField("copyright", "Copyright line", {
      placeholder: "© 2026 Your Store",
      maxLength: 200,
    }),
    listField(
      "links",
      "Links",
      [
        textField("label", "Label", { required: true, maxLength: 40 }),
        urlField("href", "Link"),
      ],
      { itemLabel: "Link", maxItems: 6 }
    ),
    ...styleFields({ background: true, spacing: true }),
  ],
  schema,
  defaults: {
    showContactEmail: true,
    showSupportLink: false,
    copyright: "",
    links: [],
    background: "muted",
    spacing: "compact",
  },
}
