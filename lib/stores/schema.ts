import { z } from "zod"

import {
  BD_CURRENCY,
  BD_LOCALE,
  BD_PHONE_ERROR,
  normalizeBdPhone,
} from "@/lib/locale/bd"
import { MEDIA_KEY_PATTERN } from "@/lib/media/keys"

/**
 * Labels a store may not claim.
 *
 * Mirrors the `stores_subdomain_reserved` constraint and the check inside
 * `create_store()`. Anything that is not one of the app's own hostnames is
 * treated as a storefront, so a merchant taking `cdn` or `status` would own a
 * hostname the platform needs next — or one a visitor reasonably reads as
 * official.
 */
export const RESERVED_SUBDOMAINS = [
  "www",
  "app",
  "api",
  "admin",
  "dashboard",
  "cdn",
  "static",
  "assets",
  "img",
  "images",
  "mail",
  "smtp",
  "imap",
  "pop",
  "ns",
  "ns1",
  "ns2",
  "dns",
  "status",
  "staging",
  "stage",
  "dev",
  "test",
  "sandbox",
  "docs",
  "help",
  "support",
  "auth",
  "login",
  "signup",
  "register",
  "bikry",
  "localhost",
  "ftp",
  "git",
  "internal",
  "vpn",
  "health",
] as const

/**
 * Store validation.
 *
 * The subdomain regex mirrors the `stores_subdomain_format` check constraint and
 * the validation inside `create_store()` exactly. If they drift, the user gets a
 * raw Postgres error instead of a field message.
 */
export const storeSubdomainSchema = z
  .string()
  .min(3, "Web address must be at least 3 characters")
  .max(40, "Web address must be 40 characters or fewer")
  .regex(
    /^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/,
    "Use lowercase letters, numbers and hyphens; start and end with a letter or number"
  )
  .refine(
    (value) => !(RESERVED_SUBDOMAINS as readonly string[]).includes(value),
    "That web address is reserved"
  )

/** The platform domain every store subdomain sits under. */
export const PLATFORM_DOMAIN = "bikry.store"

/**
 * Currencies offered at launch.
 *
 * Deliberately a fixed list rather than free text: the value is stored on the
 * product and shown to shoppers, so a typo becomes a pricing bug.
 *
 * Launch is Bangladesh-only, so BDT is the single entry. To re-add a currency
 * (Phase C/expansion), add its `{ code, label, symbol }` row here (and a
 * plan_prices row for plan billing); `formatPrice` and the store form pick it
 * up from this list.
 */
export const SUPPORTED_CURRENCIES = [
  { code: "BDT", label: "Bangladeshi Taka", symbol: "৳" },
] as const

export const createStoreSchema = z.object({
  name: z
    .string()
    .min(2, "Store name must be at least 2 characters")
    .max(80, "Store name must be 80 characters or fewer"),
  subdomain: storeSubdomainSchema,
  currency: z
    .string()
    .refine(
      (value) => SUPPORTED_CURRENCIES.some((option) => option.code === value),
      "Choose a supported currency"
    ),
})

export type CreateStoreValues = z.infer<typeof createStoreSchema>

/**
 * Limits on the child collections.
 *
 * These exist so a malformed or malicious payload cannot ask the database to
 * write an unbounded number of rows in one transaction.
 */
export const MAX_PRODUCT_IMAGES = 6
export const MAX_PRODUCT_VARIANTS = 10
export const MAX_PRODUCT_ADDONS = 10

/**
 * Largest amount one money field may hold, in major units.
 *
 * Prices are stored as integer minor units — never floating point — in a 32-bit
 * `integer` column, whose ceiling is 2,147,483,647 minor units (about 21.47
 * million). A larger amount passed validation, multiplied by 100, and then blew
 * up inside Postgres with a numeric-overflow error that reached the merchant as
 * "Could not save the product." The cap sits just under the real ceiling so
 * every accepted value fits.
 */
const MAX_MONEY_MAJOR_UNITS = 21_000_000

/** Money, in major units as typed by a human. Converted on submit. */
const moneyField = (label: string) =>
  z
    .number({ message: `Enter ${label}` })
    .min(0, `${label} cannot be negative`)
    .max(MAX_MONEY_MAJOR_UNITS, `${label} is too large`)

/**
 * An optional money field.
 *
 * There is deliberately no `.transform()` here. A transform makes zod's *input*
 * type differ from its *output* type, and react-hook-form types the whole form
 * from the resolver's input — so a transform on any field breaks inference for
 * every field. Empty inputs are normalised to `null` at the input instead, via
 * `emptyToNull` in `setValueAs`.
 */
const optionalMoneyField = (label: string) =>
  z
    .number()
    .nullable()
    .refine((value) => value === null || value >= 0, {
      message: `${label} cannot be negative`,
    })
    .refine((value) => value === null || value <= MAX_MONEY_MAJOR_UNITS, {
      message: `${label} is too large`,
    })

const optionalCount = (label: string, max: number) =>
  z
    .number()
    .int(`${label} must be a whole number`)
    .nullable()
    .refine((value) => value === null || value >= 0, {
      message: `${label} cannot be negative`,
    })
    .refine((value) => value === null || value <= max, {
      message: `${label} is too large`,
    })

/**
 * Turns an empty numeric input into `null`.
 *
 * A number input reports `""` when cleared and `NaN` through `valueAsNumber`,
 * and neither is a meaningful amount. Applied through `setValueAs` on every
 * optional numeric field.
 */
export function emptyToNull(value: unknown): number | null {
  if (value === "" || value === null || value === undefined) {
    return null
  }

  const parsed = Number(value)

  return Number.isFinite(parsed) ? parsed : null
}

/**
 * Turns an empty required numeric input into `NaN`, so zod reports the field as
 * missing rather than silently reading it as zero.
 */
export function requiredNumber(value: unknown): number {
  if (value === "" || value === null || value === undefined) {
    return Number.NaN
  }

  const parsed = Number(value)

  return Number.isFinite(parsed) ? parsed : Number.NaN
}

const optionalText = (label: string, max: number) =>
  z
    .string()
    .max(max, `${label} must be ${max} characters or fewer`)
    .optional()
    .or(z.literal(""))

/**
 * The store's public-facing settings (requirement 11.3).
 *
 * These are read by the storefront (the footer's contact block, the page's
 * metadata) and were previously un-editable, so a merchant could never fill
 * them. Validation lives here so the form and the server action agree.
 */
export const storeSettingsSchema = z.object({
  tagline: optionalText("Tagline", 200),
  description: optionalText("Description", 1000),
  contactEmail: z
    .string()
    .max(320, "Contact email must be 320 characters or fewer")
    .optional()
    .or(z.literal(""))
    .refine(
      (value) => !value || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value),
      "Enter a valid email address"
    ),
  supportUrl: optionalText("Support URL", 300).refine(
    (value) => !value || /^https?:\/\//.test(value),
    "Use a link starting with https://"
  ),
  seoTitle: optionalText("SEO title", 70),
  seoDescription: optionalText("SEO description", 320),
  /**
   * Whether the storefront asks before recording or dispatching an event.
   *
   * `REQUIRED` shows the consent banner and records nothing without a grant, so
   * a store should only choose it where the law demands opt-in. Open decision
   * 37.14 governs the eventual default.
   */
  whatsappNumber: optionalText("WhatsApp number", 40).refine(
    (value) => !value || normalizeBdPhone(value) !== null,
    BD_PHONE_ERROR
  ),
  /**
   * How far apart two orders with the same phone+store may be and still be
   * flagged as possible duplicates. Optional for callers that only touch the
   * public settings fields; the server defaults it to 60 minutes.
   */
  duplicateWindowMinutes: z
    .number()
    .int("Duplicate window must be a whole number of minutes")
    .min(1, "Use at least 1 minute")
    .max(44640, "Use 44640 minutes (31 days) or fewer")
    .optional(),
  analyticsConsentMode: z.enum(["OPTIONAL", "REQUIRED"]),
  /** Delivery charges in major units (Taka); converted to minor on save. */
  deliveryInsideDhaka: moneyField("inside-Dhaka delivery charge").default(0),
  deliveryOutsideDhaka: moneyField("outside-Dhaka delivery charge").default(0),
  freeDeliveryThreshold: optionalMoneyField("free delivery threshold").default(null),
  codEnabled: z.boolean().default(false),
  codAdvanceType: z
    .enum(["NONE", "DELIVERY_CHARGE", "FIXED", "PERCENT"])
    .default("NONE"),
  codAdvanceFixed: optionalMoneyField("fixed advance").default(null),
  codAdvancePercent: z
    .number({ message: "Enter a percentage" })
    .int("Advance percent must be a whole number")
    .min(0, "Advance percent cannot be negative")
    .max(100, "Advance percent cannot be more than 100")
    .default(0),
  codBkashNumber: optionalText("bKash number", 24).refine(
    (value) => !value || normalizeBdPhone(value) !== null,
    BD_PHONE_ERROR
  ),
  codNagadNumber: optionalText("Nagad number", 24).refine(
    (value) => !value || normalizeBdPhone(value) !== null,
    BD_PHONE_ERROR
  ),
})

export type StoreSettingsValues = z.infer<typeof storeSettingsSchema>

/**
 * Shape of a product image's object key: `{workspaceId}/{storeId}/{uuid}.{ext}`.
 *
 * That is exactly what the upload endpoint mints, and the database's
 * `storage_workspace_id` reads the first segment as the tenant. Anchoring it
 * here means a forged value — a key with a scheme, a traversal, or one that
 * belongs to another tenant — cannot reach the save, and the storefront's URL
 * builder never has to defend itself.
 */
export const productImageSchema = z.object({
  /** Object key in the media bucket, never a full URL. */
  storagePath: z
    .string()
    .min(1)
    .max(512)
    .regex(MEDIA_KEY_PATTERN, "That image reference is not valid"),
  altText: optionalText("Alt text", 200),
})

/**
 * An image as the form holds it, before upload.
 *
 * The uploaded and pending states are separate fields rather than one because
 * they need opposite things: a stored image is identified by its path, while a
 * pending one is a file in memory that has no path yet. Exactly one is set.
 *
 * This is deliberately NOT the server contract. `saveProduct` only ever accepts
 * `productImageSchema`, where `storagePath` is real — a pending file cannot
 * reach the database because there is nothing to write.
 */
export const productFormImageSchema = z
  .object({
    /** Stable while the image is in the form, so React keys survive reordering. */
    id: z.string().min(1),
    altText: optionalText("Alt text", 200),
    /** Set for an image already stored. */
    storagePath: z.string().nullable(),
    /** Set for a file picked in this session, uploaded when the form submits. */
    file: z.instanceof(File).nullable(),
    /**
     * Local object URL for a pending file.
     *
     * Held in form state rather than a ref because it is rendered: a ref change
     * does not re-run the render, and React forbids reading refs during render
     * for exactly that reason.
     */
    previewUrl: z.string().nullable(),
  })
  .refine((image) => Boolean(image.storagePath) !== Boolean(image.file), {
    message: "An image must be either stored or pending, never both",
  })

/**
 * What the browser sends when it uploads one image.
 *
 * The ids travel as query parameters rather than as form fields so the upload
 * endpoint can check permission, the plan's limits and the declared body length
 * before it reads a single byte of the body. The file itself is the request body,
 * so its own `Content-Type` and `Content-Length` are the declaration - both
 * are re-checked against the plan before anything is stored.
 *
 * Lower-cased on the way in: Postgres compares uuids case-insensitively, so an
 * upper-cased id would pass every authorization check and then mint a key the
 * save refuses (the key pattern is lower-case), leaving an object nobody can
 * reach.
 */
export const mediaUploadRequestSchema = z.object({
  workspaceId: z
    .string()
    .uuid()
    .transform((value) => value.toLowerCase()),
  storeId: z
    .string()
    .uuid()
    .transform((value) => value.toLowerCase()),
})

export const productVariantSchema = z.object({
  name: z
    .string()
    .min(1, "Give the variant a name")
    .max(80, "Variant name must be 80 characters or fewer"),
  sku: optionalText("SKU", 64),
  price: moneyField("a price"),
  compareAtPrice: optionalMoneyField("Compare-at price"),
  stockQuantity: z
    .number({ message: "Enter stock" })
    .int("Stock must be a whole number")
    .min(0, "Stock cannot be negative")
    .max(1_000_000, "Stock is too large"),
  isActive: z.boolean(),
})

export const productAddonSchema = z.object({
  name: z
    .string()
    .min(1, "Give the add-on a name")
    .max(80, "Add-on name must be 80 characters or fewer"),
  description: optionalText("Description", 300),
  price: moneyField("a price"),
  maxQuantity: z
    .number({ message: "Enter a maximum quantity" })
    .int("Maximum quantity must be a whole number")
    .min(1, "Maximum quantity must be at least 1")
    .max(100, "Maximum quantity is too large"),
  isOptional: z.boolean(),
})

/**
 * The store's single product, parameterised by how images are represented.
 *
 * The two callers need different image shapes — the form holds pending files,
 * the server action requires uploaded paths — but every other rule is identical.
 * Writing those rules twice would let them drift, so the body is defined once
 * and instantiated twice below.
 *
 * Price is entered in major units and converted to minor units on submit, which
 * is the opposite of how it is stored. Money is never held as a float.
 */
function defineProductSchema<Images extends z.ZodTypeAny>(images: Images) {
  return (
    z
      .object({
        title: z
          .string()
          .min(2, "Product name must be at least 2 characters")
          .max(120, "Product name must be 120 characters or fewer"),
        summary: optionalText("Short description", 200),
        description: optionalText("Description", 5000),
        sku: optionalText("SKU", 64),
        price: moneyField("a price"),
        compareAtPrice: optionalMoneyField("Compare-at price"),
        costPerItem: optionalMoneyField("Cost per item"),
        availability: z.enum(["DRAFT", "AVAILABLE", "SOLD_OUT", "ARCHIVED"]),

        trackInventory: z.boolean(),
        stockQuantity: z
          .number({ message: "Enter stock" })
          .int("Stock must be a whole number")
          .min(0, "Stock cannot be negative")
          .max(1_000_000, "Stock is too large"),
        lowStockThreshold: optionalCount("Low stock threshold", 1_000_000),
        allowBackorder: z.boolean(),

        requiresShipping: z.boolean(),
        weightGrams: optionalCount("Weight", 1_000_000),
        taxable: z.boolean(),

        metaTitle: optionalText("Meta title", 70),
        metaDescription: optionalText("Meta description", 320),

        images,
        variants: z
          .array(productVariantSchema)
          .max(MAX_PRODUCT_VARIANTS, `Up to ${MAX_PRODUCT_VARIANTS} variants`),
        addons: z
          .array(productAddonSchema)
          .max(MAX_PRODUCT_ADDONS, `Up to ${MAX_PRODUCT_ADDONS} add-ons`),
      })
      .refine(
        (data) =>
          data.compareAtPrice === null || data.compareAtPrice > data.price,
        {
          message: "Compare-at price must be higher than the price",
          path: ["compareAtPrice"],
        }
      )
      // A variant is checked as well as the product: the same struck-through
      // price that must exceed the actual price on the product is rendered on
      // the variant row, so a lower one there advertises a fake discount.
      .refine(
        (data) =>
          data.variants.every(
            (variant) =>
              variant.compareAtPrice === null ||
              variant.compareAtPrice > variant.price
          ),
        {
          message: "Variant compare-at price must be higher than its price",
          path: ["variants"],
        }
      )
      // A variant name identifies the option at checkout, so duplicates would make
      // the shopper's choice ambiguous. The database enforces this too; catching it
      // here turns a constraint violation into a field message.
      .refine(
        (data) =>
          new Set(data.variants.map((v) => v.name.trim())).size ===
          data.variants.length,
        { message: "Variant names must be unique", path: ["variants"] }
      )
      .refine(
        (data) =>
          new Set(data.addons.map((a) => a.name.trim())).size ===
          data.addons.length,
        { message: "Add-on names must be unique", path: ["addons"] }
      )
  )
}

const imageList = z
  .array(productImageSchema)
  .max(MAX_PRODUCT_IMAGES, `Up to ${MAX_PRODUCT_IMAGES} images`)
  // The path is globally unique, and `save_product` upserts on it, so the same
  // image twice in one payload would reach Postgres as two rows for one conflict
  // target - an opaque `21000` rather than a field message.
  .refine(
    (images) =>
      new Set(images.map((image) => image.storagePath)).size === images.length,
    { message: "The same image cannot be attached twice" }
  )

/** The server contract: every image is already in storage. */
export const productSchema = defineProductSchema(imageList)

/** What the form holds, including files that have not been uploaded yet. */
export const productFormSchema = defineProductSchema(
  z
    .array(productFormImageSchema)
    .max(MAX_PRODUCT_IMAGES, `Up to ${MAX_PRODUCT_IMAGES} images`)
)

export type ProductImageValues = z.infer<typeof productImageSchema>
export type ProductFormImageValues = z.infer<typeof productFormImageSchema>
export type ProductVariantValues = z.infer<typeof productVariantSchema>
export type ProductAddonValues = z.infer<typeof productAddonSchema>

/** What the form submits, before images are resolved to stored paths. */
export type ProductFormValues = z.infer<typeof productFormSchema>
/** What `saveProduct` accepts. */
export type ProductValues = z.infer<typeof productSchema>

/** Converts a major-unit price to the integer minor units used in storage. */
export function toMinorUnits(amount: number): number {
  // Rounds rather than truncates so 29.999 does not silently become 29.99.
  return Math.round(amount * 100)
}

/** Converts stored minor units back to a major-unit number for a form field. */
export function toMajorUnits(amountMinor: number): number {
  return amountMinor / 100
}

/**
 * Derives a subdomain suggestion from a store name.
 *
 * Accents are stripped rather than dropped so "Café Noir" becomes "cafe-noir"
 * instead of "caf-noir".
 */
export function suggestSubdomain(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "")
}

/**
 * Formats minor units for display, e.g. 290000 -> "৳2,900.00".
 *
 * BDT goes through `Intl` with `en-BD` and `currencyDisplay: "narrowSymbol"`:
 * the default `symbol` display renders "BDT 2,900.00" in Node's ICU, while
 * `narrowSymbol` renders the taka sign "৳2,900.00". Grouping comes from the
 * locale so large figures (৳75,900.00) never read as a smaller number.
 */
export function formatPrice(amountMinor: number, currency: string): string {
  const code = currency.trim().toUpperCase()

  if (code === BD_CURRENCY) {
    return new Intl.NumberFormat(BD_LOCALE, {
      style: "currency",
      currency: BD_CURRENCY,
      currencyDisplay: "narrowSymbol",
    }).format(amountMinor / 100)
  }

  const option = SUPPORTED_CURRENCIES.find((entry) => entry.code === code)

  const formatted = new Intl.NumberFormat(BD_LOCALE, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amountMinor / 100)

  return option ? `${option.symbol}${formatted}` : `${formatted} ${currency}`
}
