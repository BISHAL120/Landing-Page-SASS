/**
 * The storefront's settings subset.
 *
 * Lives in its own module so both the database resolver's mapping and the
 * editor's can share the shape without importing React.
 */
export type StorefrontSettings = {
  tagline: string
  description: string
  contactEmail: string
  supportUrl: string
  seoTitle: string
  seoDescription: string
  whatsappNumber: string
}

/**
 * Narrows the resolver's jsonb settings object.
 *
 * The resolver builds this with jsonb_build_object, so every key is present and
 * every value is a string or null. Read defensively anyway: a null is common
 * (store_settings columns are nullable) and a section should render an empty
 * string rather than the text "null".
 */
export function toStorefrontSettings(raw: unknown): StorefrontSettings {
  const source =
    typeof raw === "object" && raw !== null
      ? (raw as Record<string, unknown>)
      : {}

  const read = (key: string): string => {
    const value = source[key]
    return typeof value === "string" ? value : ""
  }

  return {
    tagline: read("tagline"),
    description: read("description"),
    contactEmail: read("contactEmail"),
    supportUrl: read("supportUrl"),
    seoTitle: read("seoTitle"),
    seoDescription: read("seoDescription"),
    whatsappNumber: read("whatsappNumber"),
  }
}
