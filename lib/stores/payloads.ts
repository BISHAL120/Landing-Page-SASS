import type {
  ProductAddonValues,
  ProductImageValues,
  ProductValues,
  ProductVariantValues,
} from "@/lib/stores/schema"
import { toMinorUnits } from "@/lib/stores/schema"

/**
 * Converts validated form values into the JSON payload `save_product()` expects.
 *
 * Two things happen here and nowhere else:
 *
 *  - money moves from major units (what a human typed) to integer minor units
 *    (what is stored), so there is exactly one rounding step in the flow;
 *  - empty strings become `null`, because the database stores "absent" rather
 *    than "blank" and a `''` in a numeric column would fail its cast.
 */

function blankToNull(value: string | undefined): string | null {
  if (value === undefined) {
    return null
  }

  const trimmed = value.trim()

  return trimmed === "" ? null : trimmed
}

function moneyToMinor(value: number | null): number | null {
  return value === null ? null : toMinorUnits(value)
}

export function toProductPayload(values: ProductValues) {
  return {
    title: values.title,
    summary: blankToNull(values.summary),
    description: blankToNull(values.description),
    sku: blankToNull(values.sku),
    price_minor: toMinorUnits(values.price),
    compare_at_price_minor: moneyToMinor(values.compareAtPrice),
    cost_per_item_minor: moneyToMinor(values.costPerItem),
    availability: values.availability,
    track_inventory: values.trackInventory,
    stock_quantity: values.stockQuantity,
    low_stock_threshold: values.lowStockThreshold,
    allow_backorder: values.allowBackorder,
    requires_shipping: values.requiresShipping,
    weight_grams: values.weightGrams,
    taxable: values.taxable,
    meta_title: blankToNull(values.metaTitle),
    meta_description: blankToNull(values.metaDescription),
  }
}

export function toVariantPayload(variant: ProductVariantValues) {
  return {
    name: variant.name.trim(),
    sku: blankToNull(variant.sku),
    price_minor: toMinorUnits(variant.price),
    compare_at_price_minor: moneyToMinor(variant.compareAtPrice),
    stock_quantity: variant.stockQuantity,
    is_active: variant.isActive,
  }
}

export function toAddonPayload(addon: ProductAddonValues) {
  return {
    name: addon.name.trim(),
    description: blankToNull(addon.description),
    price_minor: toMinorUnits(addon.price),
    max_quantity: addon.maxQuantity,
    is_optional: addon.isOptional,
    is_active: true,
  }
}

/**
 * One product image, as `save_product()` expects it.
 *
 * The size is handed in rather than taken from the form values: it is measured
 * from the object itself, and only that measurement is allowed to set it. A size
 * a client sends is not part of `productImageSchema`, so it never reaches here.
 */
export function toImagePayload(image: ProductImageValues, byteSize: number) {
  return {
    storage_path: image.storagePath,
    alt_text: blankToNull(image.altText),
    byte_size: byteSize,
  }
}
