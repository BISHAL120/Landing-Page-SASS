import { z } from "zod"

import { numberField, styleFields, textField } from "../fields"
import type { SectionDefinition } from "../types"

/** Renders the product images the merchant already uploaded. */
const schema = z.object({
  heading: z.string().max(120),
  columns: z.number().int().min(2).max(4),
  background: z.enum(["default", "muted", "accent"]),
  spacing: z.enum(["compact", "normal", "roomy"]),
})

export type GalleryGridProps = z.infer<typeof schema>

export const galleryGrid: SectionDefinition<GalleryGridProps> = {
  component: "gallery",
  variant: "grid",
  version: 1,
  name: "Gallery",
  description: "Your product images in a grid.",
  category: "GALLERY",
  tags: ["gallery", "images", "photos"],
  status: "PUBLISHED",
  fields: [
    textField("heading", "Heading", { maxLength: 120 }),
    numberField("columns", "Columns", { min: 2, max: 4 }),
    ...styleFields({ background: true, spacing: true }),
  ],
  schema,
  defaults: {
    heading: "",
    columns: 3,
    background: "default",
    spacing: "normal",
  },
}
