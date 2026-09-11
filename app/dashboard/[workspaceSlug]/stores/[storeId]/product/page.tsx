import Link from "next/link"
import { notFound } from "next/navigation"

import ProductForm from "@/components/stores/product-form"
import { requireWorkspaceBySlug } from "@/lib/tenancy/router"
import { getLimit } from "@/lib/entitlements/service"
import { effectiveImageLimit } from "@/lib/stores/images"
import { getStoreDetail } from "@/lib/stores/queries"
import {
  SUPPORTED_CURRENCIES,
  toMajorUnits,
  type ProductFormValues,
} from "@/lib/stores/schema"

/**
 * Builds the form's starting state.
 *
 * Money is converted back to major units here so the merchant edits the number
 * they originally typed; the reverse conversion happens once on submit.
 */
function toFormValues(
  detail: NonNullable<Awaited<ReturnType<typeof getStoreDetail>>>
): ProductFormValues {
  const { product, images, variants, addons } = detail

  if (!product) {
    return {
      title: "",
      summary: "",
      description: "",
      sku: "",
      price: 0,
      compareAtPrice: null,
      costPerItem: null,
      availability: "DRAFT",
      trackInventory: false,
      stockQuantity: 0,
      lowStockThreshold: null,
      allowBackorder: false,
      requiresShipping: true,
      weightGrams: null,
      taxable: true,
      metaTitle: "",
      metaDescription: "",
      images: [],
      variants: [],
      addons: [],
    }
  }

  return {
    title: product.title,
    summary: product.summary ?? "",
    description: product.description ?? "",
    sku: product.sku ?? "",
    price: toMajorUnits(product.price_minor),
    compareAtPrice:
      product.compare_at_price_minor === null
        ? null
        : toMajorUnits(product.compare_at_price_minor),
    costPerItem:
      product.cost_per_item_minor === null
        ? null
        : toMajorUnits(product.cost_per_item_minor),
    availability: product.availability,
    trackInventory: product.track_inventory,
    stockQuantity: product.stock_quantity,
    lowStockThreshold: product.low_stock_threshold,
    allowBackorder: product.allow_backorder,
    requiresShipping: product.requires_shipping,
    weightGrams: product.weight_grams,
    taxable: product.taxable,
    metaTitle: product.meta_title ?? "",
    metaDescription: product.meta_description ?? "",
    // Order comes from the query, and the array order is what the form posts
    // back — the first image stays the primary one.
    images: images.map((image) => ({
      id: image.id,
      altText: image.alt_text ?? "",
      storagePath: image.storage_path,
      // Already in storage, so there is nothing to upload on submit.
      file: null,
      previewUrl: null,
    })),
    variants: variants.map((variant) => ({
      name: variant.name,
      sku: variant.sku ?? "",
      price: toMajorUnits(variant.price_minor),
      compareAtPrice:
        variant.compare_at_price_minor === null
          ? null
          : toMajorUnits(variant.compare_at_price_minor),
      stockQuantity: variant.stock_quantity,
      isActive: variant.is_active,
    })),
    addons: addons.map((addon) => ({
      name: addon.name,
      description: addon.description ?? "",
      price: toMajorUnits(addon.price_minor),
      maxQuantity: addon.max_quantity,
      isOptional: addon.is_optional,
    })),
  }
}

const Page = async ({
  params,
}: {
  params: Promise<{ workspaceSlug: string; storeId: string }>
}) => {
  const { workspaceSlug, storeId } = await params

  const { workspace } = await requireWorkspaceBySlug(
    workspaceSlug,
    "store.manage"
  )

  const [detail, planImageLimit] = await Promise.all([
    getStoreDetail(workspace.id, storeId),
    getLimit(workspace.id, "media.max_file_bytes"),
  ])

  // The plan entitlement can only tighten the platform cap, so the form and the
  // server action resolve the limit the same way and reject the same files.
  const maxImageBytes = effectiveImageLimit(planImageLimit)

  if (!detail) {
    notFound()
  }

  const { store, product } = detail
  const currencyOption = SUPPORTED_CURRENCIES.find(
    (option) => option.code === store.currency
  )

  return (
    <div className="flex flex-col gap-8">
      <div>
        <Link
          href={`/dashboard/${workspaceSlug}/stores/${store.id}`}
          className="text-sm font-medium text-[#FF5C00] transition-opacity hover:opacity-80"
        >
          &larr; Back to {store.name}
        </Link>
        <h1 className="mt-4 font-heading text-2xl font-semibold tracking-tight text-white">
          {product ? "Edit product" : "Add your product"}
        </h1>
        <p className="mt-1 text-sm text-white/50">
          This store sells one product. Everything here appears on your
          storefront and checkout.
        </p>
      </div>

      <div className="max-w-3xl">
        <ProductForm
          workspaceId={workspace.id}
          workspaceSlug={workspaceSlug}
          storeId={store.id}
          currency={store.currency}
          maxImageBytes={maxImageBytes}
          isNew={!product}
          defaultValues={toFormValues(detail)}
        />
      </div>

      <p className="text-xs text-white/40">
        Prices are stored in {store.currency}
        {currencyOption && currencyOption.symbol !== store.currency
          ? ` (${currencyOption.symbol})`
          : ""}
        , the currency set when the store was created.
      </p>
    </div>
  )
}

export default Page
