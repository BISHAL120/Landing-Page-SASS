"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import {
  Controller,
  useFieldArray,
  useForm,
  useWatch,
  type Control,
} from "react-hook-form"
import { zodResolver } from "@hookform/resolvers/zod"
import { toast } from "sonner"
import { HugeiconsIcon } from "@hugeicons/react"
import { Add01Icon, Cancel01Icon } from "@hugeicons/core-free-icons"

import { ProductImageUploader } from "@/components/stores/product-image-uploader"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { cn } from "@/lib/utils"
import { deleteProductImages, saveProduct } from "@/lib/stores/actions"
import { PRODUCT_CREATED_FLAG, PRODUCT_CREATED_VALUE } from "@/lib/stores/flash"
import { uploadPendingImages } from "@/lib/stores/upload"
import {
  MAX_PRODUCT_ADDONS,
  MAX_PRODUCT_VARIANTS,
  SUPPORTED_CURRENCIES,
  emptyToNull,
  productFormSchema,
  requiredNumber,
  type ProductFormValues,
} from "@/lib/stores/schema"

const AVAILABILITY_OPTIONS = [
  {
    value: "DRAFT",
    label: "Draft",
    hint: "Only you can see it. Shoppers cannot order yet.",
  },
  {
    value: "AVAILABLE",
    label: "Available",
    hint: "Shoppers can see and order this product.",
  },
  {
    value: "SOLD_OUT",
    label: "Sold out",
    hint: "Visible, but ordering is disabled.",
  },
  {
    value: "ARCHIVED",
    label: "Archived",
    hint: "Hidden from the storefront.",
  },
] as const

const inputClass =
  "h-10 rounded-lg border-white/15 bg-white/[0.03] text-white placeholder:text-white/30 focus-visible:border-[#FF5C00] focus-visible:ring-[#FF5C00]/25"

const moneyWrapClass =
  "flex items-center overflow-hidden rounded-lg border border-white/15 bg-white/[0.03] focus-within:border-[#FF5C00] focus-within:ring-3 focus-within:ring-[#FF5C00]/25"

/** A titled block of related fields. */
function Section({
  title,
  description,
  children,
  action,
}: {
  title: string
  description?: string
  children: React.ReactNode
  action?: React.ReactNode
}) {
  return (
    <section className="flex flex-col gap-4 rounded-xl border border-white/10 bg-[#121212] p-5 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-medium tracking-wide text-white/80 uppercase">
            {title}
          </h2>
          {description && (
            <p className="mt-1 text-xs text-white/45">{description}</p>
          )}
        </div>
        {action}
      </div>
      {children}
    </section>
  )
}

function FieldError({ message }: { message?: string }) {
  if (!message) {
    return null
  }

  return (
    <p role="alert" className="text-sm text-red-400">
      {message}
    </p>
  )
}

/** A labelled switch row, wired through Controller for the Radix component. */
function SwitchRow({
  control,
  name,
  label,
  hint,
}: {
  control: Control<ProductFormValues>
  name: "trackInventory" | "allowBackorder" | "requiresShipping" | "taxable"
  label: string
  hint: string
}) {
  return (
    <Controller
      control={control}
      name={name}
      render={({ field }) => (
        <label className="flex cursor-pointer items-start justify-between gap-4 rounded-lg border border-white/10 bg-white/[0.02] p-3">
          <span className="min-w-0">
            <span className="block text-sm text-white/80">{label}</span>
            <span className="mt-0.5 block text-xs text-white/45">{hint}</span>
          </span>
          <Switch
            checked={field.value}
            onCheckedChange={field.onChange}
            className="mt-0.5 data-checked:bg-[#FF5C00]"
          />
        </label>
      )}
    />
  )
}

const ProductForm = ({
  workspaceId,
  workspaceSlug,
  storeId,
  currency,
  maxImageBytes,
  isNew,
  defaultValues,
}: {
  workspaceId: string
  workspaceSlug: string
  storeId: string
  currency: string
  /**
   * Resolved image limit, already capped by the platform maximum. Always a
   * number, so the picker and the server cannot disagree about which applies.
   */
  maxImageBytes: number
  /** True when the store has no product yet, which changes where saving leads. */
  isNew: boolean
  defaultValues: ProductFormValues
}) => {
  const router = useRouter()
  const [phase, setPhase] = useState<"idle" | "uploading" | "saving">("idle")

  const currencyOption = SUPPORTED_CURRENCIES.find(
    (option) => option.code === currency
  )
  const symbol = currencyOption?.symbol ?? currency

  const {
    register,
    control,
    handleSubmit,
    setError,
    reset,
    formState: { errors, isSubmitting, isDirty },
  } = useForm<ProductFormValues>({
    resolver: zodResolver(productFormSchema),
    defaultValues,
  })

  const variants = useFieldArray({ control, name: "variants" })
  // Add-ons are stored and validated, but the checkout form has no add-on
  // selection and `create_order` does not price them - a shopper can never buy
  // one. The editor is withdrawn until that is wired up, because offering it let
  // a merchant configure something inert. Kept as a flag rather than deleted so
  // any rows a merchant already saved still round-trip on the next save.
  const addOnsPurchasable = false
  const addons = useFieldArray({ control, name: "addons" })

  const trackInventory = useWatch({ control, name: "trackInventory" })
  const requiresShipping = useWatch({ control, name: "requiresShipping" })
  const hasVariants =
    (useWatch({ control, name: "variants" })?.length ?? 0) > 0

  const busy = isSubmitting || phase !== "idle"

  /**
   * Uploads any newly picked images, then saves the product.
   *
   * Order matters: the database must never reference an object that does not
   * exist, so uploads go first. The reverse risk — uploaded objects with no
   * database row — is handled by deleting them if the save fails, which is the
   * whole point of deferring uploads to this moment.
   */
  const onSubmit = async (values: ProductFormValues) => {
    // Paths uploaded during this submission. Tracked so a failure part-way
    // through can clean up after itself instead of leaving storage the merchant
    // pays for and cannot see.
    let uploadedPaths: string[] = []

    try {
      // 1. Push the pending files to storage.
      setPhase("uploading")

      const uploaded = await uploadPendingImages(
        workspaceId,
        storeId,
        values.images
      )

      if (!uploaded.ok) {
        // Whatever did upload is unreferenced, so remove it rather than leaving
        // the merchant with storage they are paying for and cannot see.
        if (uploaded.uploadedPaths.length > 0) {
          await deleteProductImages(workspaceId, uploaded.uploadedPaths)
        }

        toast.error("Could not upload your images", {
          description: uploaded.error,
        })
        return
      }

      uploadedPaths = [...uploaded.paths.values()]

      // 2. Swap each pending image for the path it landed at.
      const resolvedImages = values.images.map((image) => ({
        storagePath: image.storagePath ?? uploaded.paths.get(image.id) ?? "",
        altText: image.altText,
      }))

      // 3. Save.
      setPhase("saving")

      const result = await saveProduct(workspaceId, storeId, {
        ...values,
        images: resolvedImages,
      })

      if (!result.ok) {
        // The product was not written, so the objects just uploaded belong to
        // nothing. Remove them and let a retry upload again.
        if (uploadedPaths.length > 0) {
          await deleteProductImages(workspaceId, uploadedPaths)
        }

        uploadedPaths = []

        if (result.field) {
          setError(result.field, { message: result.error })
        }

        toast.error("Could not save the product", { description: result.error })
        return
      }

      // The objects are referenced from here on, so nothing below may delete
      // them.
      uploadedPaths = []

      // 4. Take the merchant somewhere that reflects the result.
      if (isNew) {
        // A redirect unmounts this form, so the confirmation is delivered by the
        // store page rather than toasted here and immediately lost.
        router.push(
          `/dashboard/${workspaceSlug}/stores/${storeId}?${PRODUCT_CREATED_FLAG}=${PRODUCT_CREATED_VALUE}`
        )
        return
      }

      // Editing: stay put so they can keep working, and show the saved state.
      reset(
        {
          ...values,
          images: values.images.map((image, index) => ({
            id: image.id,
            altText: image.altText,
            storagePath: resolvedImages[index].storagePath,
            file: null,
            // Now stored, so the local preview is no longer the source.
            previewUrl: null,
          })),
        },
        { keepDirty: false }
      )

      toast.success("Product saved", {
        description: "Your changes are live on the store.",
      })

      router.refresh()
    } catch {
      // A Server Action that rejects (dropped connection, expired session, an
      // unexpected database error) used to skip the phase reset entirely: the
      // form stayed on "Uploading images…" with the submit button disabled for
      // good, and every later edit was unrecoverable without a reload.
      if (uploadedPaths.length > 0) {
        await deleteProductImages(workspaceId, uploadedPaths).catch(
          () => undefined
        )
      }

      toast.error("Something went wrong", {
        description: "Your product was not saved. Please try again.",
      })
    } finally {
      setPhase("idle")
    }
  }

  /** Surfaces validation failures, which otherwise scroll silently past. */
  const onInvalid = () => {
    toast.error("Check the highlighted fields", {
      description: "Some details are missing or need fixing before saving.",
    })
  }

  return (
    <form
      onSubmit={handleSubmit(onSubmit, onInvalid)}
      noValidate
      className="flex flex-col gap-5"
    >
      <Section
        title="Product"
        description="What you are selling, and the words a shopper reads first."
      >
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="flex flex-col gap-2">
            <Label htmlFor="title" className="text-white">
              Product name
            </Label>
            <Input
              id="title"
              type="text"
              placeholder="Noise Cancelling Headphones"
              aria-invalid={Boolean(errors.title)}
              className={inputClass}
              {...register("title")}
            />
            <FieldError message={errors.title?.message} />
          </div>

          <div className="flex flex-col gap-2">
            <Label htmlFor="sku" className="text-white">
              SKU <span className="font-normal text-white/35">(optional)</span>
            </Label>
            <Input
              id="sku"
              type="text"
              placeholder="SONIC-ONE-BLK"
              aria-invalid={Boolean(errors.sku)}
              className={inputClass}
              {...register("sku")}
            />
            <FieldError message={errors.sku?.message} />
          </div>
        </div>

        <div className="flex flex-col gap-2">
          <Label htmlFor="summary" className="text-white">
            Short description{" "}
            <span className="font-normal text-white/35">(optional)</span>
          </Label>
          <Input
            id="summary"
            type="text"
            placeholder="Immerse yourself in pure sound."
            aria-invalid={Boolean(errors.summary)}
            className={inputClass}
            {...register("summary")}
          />
          <p className="text-xs text-white/40">
            One line, shown under the product name in listings.
          </p>
          <FieldError message={errors.summary?.message} />
        </div>

        <div className="flex flex-col gap-2">
          <Label htmlFor="description" className="text-white">
            Full description{" "}
            <span className="font-normal text-white/35">(optional)</span>
          </Label>
          <Textarea
            id="description"
            rows={5}
            placeholder="What it is, what it does, and why someone should buy it."
            aria-invalid={Boolean(errors.description)}
            className="rounded-lg border-white/15 bg-white/[0.03] text-white placeholder:text-white/30 focus-visible:border-[#FF5C00] focus-visible:ring-[#FF5C00]/25"
            {...register("description")}
          />
          <FieldError message={errors.description?.message} />
        </div>
      </Section>

      <Section
        title="Images"
        description="The first image is the main one, used in listings and link previews."
      >
        <Controller
          control={control}
          name="images"
          render={({ field }) => (
            <ProductImageUploader
              images={field.value}
              onChange={field.onChange}
              maxBytes={maxImageBytes}
              disabled={busy}
              isSubmitting={phase === "uploading"}
            />
          )}
        />
      </Section>

      <Section title="Pricing" description={`Charged in ${currency}.`}>
        <div className="grid gap-4 lg:grid-cols-3">
          <div className="flex flex-col gap-2">
            <Label htmlFor="price" className="text-white">
              Price
            </Label>
            <div className={moneyWrapClass}>
              <span className="shrink-0 pl-3 text-sm text-white/50">
                {symbol}
              </span>
              <input
                id="price"
                type="number"
                step="0.01"
                min="0"
                inputMode="decimal"
                placeholder="199.00"
                aria-invalid={Boolean(errors.price)}
                className="h-10 min-w-0 flex-1 bg-transparent px-2 text-white outline-none placeholder:text-white/30"
                {...register("price", { setValueAs: requiredNumber })}
              />
            </div>
            <FieldError message={errors.price?.message} />
          </div>

          <div className="flex flex-col gap-2">
            <Label htmlFor="compareAtPrice" className="text-white">
              Compare-at price{" "}
              <span className="font-normal text-white/35">(optional)</span>
            </Label>
            <div className={moneyWrapClass}>
              <span className="shrink-0 pl-3 text-sm text-white/50">
                {symbol}
              </span>
              <input
                id="compareAtPrice"
                type="number"
                step="0.01"
                min="0"
                inputMode="decimal"
                placeholder="249.00"
                aria-invalid={Boolean(errors.compareAtPrice)}
                className="h-10 min-w-0 flex-1 bg-transparent px-2 text-white outline-none placeholder:text-white/30"
                {...register("compareAtPrice", { setValueAs: emptyToNull })}
              />
            </div>
            <p className="text-xs text-white/40">
              Shown struck through beside the price.
            </p>
            <FieldError message={errors.compareAtPrice?.message} />
          </div>

          <div className="flex flex-col gap-2">
            <Label htmlFor="costPerItem" className="text-white">
              Cost per item{" "}
              <span className="font-normal text-white/35">(optional)</span>
            </Label>
            <div className={moneyWrapClass}>
              <span className="shrink-0 pl-3 text-sm text-white/50">
                {symbol}
              </span>
              <input
                id="costPerItem"
                type="number"
                step="0.01"
                min="0"
                inputMode="decimal"
                placeholder="80.00"
                aria-invalid={Boolean(errors.costPerItem)}
                className="h-10 min-w-0 flex-1 bg-transparent px-2 text-white outline-none placeholder:text-white/30"
                {...register("costPerItem", { setValueAs: emptyToNull })}
              />
            </div>
            <p className="text-xs text-white/40">
              Never shown to shoppers. Used for margin reporting.
            </p>
            <FieldError message={errors.costPerItem?.message} />
          </div>
        </div>
      </Section>

      <Section
        title="Inventory"
        description="Only tracked products stop selling when stock runs out."
      >
        <SwitchRow
          control={control}
          name="trackInventory"
          label="Track quantity"
          hint="Reduce stock as orders are placed, and block sales at zero."
        />

        {trackInventory && (
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="flex flex-col gap-2">
              <Label htmlFor="stockQuantity" className="text-white">
                {hasVariants
                  ? "Stock (overridden by variants)"
                  : "Stock on hand"}
              </Label>
              <Input
                id="stockQuantity"
                type="number"
                min="0"
                step="1"
                aria-invalid={Boolean(errors.stockQuantity)}
                className={inputClass}
                {...register("stockQuantity", { setValueAs: requiredNumber })}
              />
              {hasVariants && (
                <p className="text-xs text-white/40">
                  This product has variants, so each variant keeps its own stock
                  below.
                </p>
              )}
              <FieldError message={errors.stockQuantity?.message} />
            </div>

            <div className="flex flex-col gap-2">
              <Label htmlFor="lowStockThreshold" className="text-white">
                Low stock alert{" "}
                <span className="font-normal text-white/35">(optional)</span>
              </Label>
              <Input
                id="lowStockThreshold"
                type="number"
                min="0"
                step="1"
                placeholder="5"
                aria-invalid={Boolean(errors.lowStockThreshold)}
                className={inputClass}
                {...register("lowStockThreshold", { setValueAs: emptyToNull })}
              />
              <p className="text-xs text-white/40">
                Warn on the dashboard at or below this level.
              </p>
              <FieldError message={errors.lowStockThreshold?.message} />
            </div>
          </div>
        )}

        <SwitchRow
          control={control}
          name="allowBackorder"
          label="Allow backorders"
          hint="Keep taking orders at zero stock, and fulfil them later."
        />
      </Section>

      <Section
        title="Variants"
        description="Sizes, colours or bundles — each with its own price and stock. Leave empty to sell one option at the price above."
        action={
          <Button
            type="button"
            variant="outline"
            disabled={variants.fields.length >= MAX_PRODUCT_VARIANTS}
            onClick={() =>
              variants.append({
                name: "",
                sku: "",
                price: 0,
                compareAtPrice: null,
                stockQuantity: 0,
                isActive: true,
              })
            }
            className="h-9 rounded-lg border-white/15 bg-transparent text-sm text-white/80 hover:bg-white/5 hover:text-white"
          >
            <HugeiconsIcon icon={Add01Icon} className="mr-1.5 size-4" />
            Add variant
          </Button>
        }
      >
        {variants.fields.length === 0 ? (
          <p className="rounded-lg border border-dashed border-white/10 px-4 py-6 text-center text-sm text-white/40">
            No variants. The product is sold as a single option.
          </p>
        ) : (
          <ul className="flex flex-col gap-3">
            {variants.fields.map((field, index) => (
              <li
                key={field.id}
                className="flex flex-col gap-3 rounded-lg border border-white/10 bg-white/[0.02] p-3"
              >
                <div className="grid gap-3 lg:grid-cols-4">
                  <div className="flex flex-col gap-1.5">
                    <Label className="text-xs text-white/50">Name</Label>
                    <Input
                      type="text"
                      placeholder="Large / Black"
                      className={inputClass}
                      {...register(`variants.${index}.name`)}
                    />
                    <FieldError
                      message={errors.variants?.[index]?.name?.message}
                    />
                  </div>

                  <div className="flex flex-col gap-1.5">
                    <Label className="text-xs text-white/50">
                      SKU <span className="text-white/30">(optional)</span>
                    </Label>
                    <Input
                      type="text"
                      className={inputClass}
                      {...register(`variants.${index}.sku`)}
                    />
                  </div>

                  <div className="flex flex-col gap-1.5">
                    <Label className="text-xs text-white/50">Price</Label>
                    <div className={moneyWrapClass}>
                      <span className="shrink-0 pl-3 text-sm text-white/50">
                        {symbol}
                      </span>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        inputMode="decimal"
                        className="h-10 min-w-0 flex-1 bg-transparent px-2 text-white outline-none"
                        {...register(`variants.${index}.price`, {
                          setValueAs: requiredNumber,
                        })}
                      />
                    </div>
                    <FieldError
                      message={errors.variants?.[index]?.price?.message}
                    />
                  </div>

                  <div className="flex flex-col gap-1.5">
                    <Label className="text-xs text-white/50">Stock</Label>
                    <Input
                      type="number"
                      min="0"
                      step="1"
                      className={inputClass}
                      {...register(`variants.${index}.stockQuantity`, {
                        setValueAs: requiredNumber,
                      })}
                    />
                    <FieldError
                      message={errors.variants?.[index]?.stockQuantity?.message}
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3">
                  <Controller
                    control={control}
                    name={`variants.${index}.isActive`}
                    render={({ field: activeField }) => (
                      <label className="flex cursor-pointer items-center gap-2 text-xs text-white/60">
                        <Switch
                          size="sm"
                          checked={activeField.value}
                          onCheckedChange={activeField.onChange}
                          className="data-checked:bg-[#FF5C00]"
                        />
                        Available to buy
                      </label>
                    )}
                  />

                  <button
                    type="button"
                    onClick={() => variants.remove(index)}
                    className="flex items-center gap-1.5 text-xs text-white/50 transition-colors hover:text-red-400"
                  >
                    <HugeiconsIcon icon={Cancel01Icon} className="size-3.5" />
                    Remove variant
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}

        {typeof errors.variants?.message === "string" && (
          <FieldError message={errors.variants.message} />
        )}
      </Section>

      {addOnsPurchasable && (
      <Section
        title="Add-ons"
        description="Optional extras a shopper can attach to the order, like gift wrapping or an extended warranty."
        action={
          <Button
            type="button"
            variant="outline"
            disabled={addons.fields.length >= MAX_PRODUCT_ADDONS}
            onClick={() =>
              addons.append({
                name: "",
                description: "",
                price: 0,
                maxQuantity: 1,
                isOptional: true,
              })
            }
            className="h-9 rounded-lg border-white/15 bg-transparent text-sm text-white/80 hover:bg-white/5 hover:text-white"
          >
            <HugeiconsIcon icon={Add01Icon} className="mr-1.5 size-4" />
            Add add-on
          </Button>
        }
      >
        {addons.fields.length === 0 ? (
          <p className="rounded-lg border border-dashed border-white/10 px-4 py-6 text-center text-sm text-white/40">
            No add-ons. Shoppers buy only the product.
          </p>
        ) : (
          <ul className="flex flex-col gap-3">
            {addons.fields.map((field, index) => (
              <li
                key={field.id}
                className="flex flex-col gap-3 rounded-lg border border-white/10 bg-white/[0.02] p-3"
              >
                <div className="grid gap-3 lg:grid-cols-4">
                  <div className="flex flex-col gap-1.5">
                    <Label className="text-xs text-white/50">Name</Label>
                    <Input
                      type="text"
                      placeholder="Gift wrapping"
                      className={inputClass}
                      {...register(`addons.${index}.name`)}
                    />
                    <FieldError
                      message={errors.addons?.[index]?.name?.message}
                    />
                  </div>

                  <div className="flex flex-col gap-1.5 lg:col-span-2">
                    <Label className="text-xs text-white/50">
                      Description{" "}
                      <span className="text-white/30">(optional)</span>
                    </Label>
                    <Input
                      type="text"
                      placeholder="Wrapped in recycled paper with a note."
                      className={inputClass}
                      {...register(`addons.${index}.description`)}
                    />
                  </div>

                  <div className="flex flex-col gap-1.5">
                    <Label className="text-xs text-white/50">Price</Label>
                    <div className={moneyWrapClass}>
                      <span className="shrink-0 pl-3 text-sm text-white/50">
                        {symbol}
                      </span>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        inputMode="decimal"
                        className="h-10 min-w-0 flex-1 bg-transparent px-2 text-white outline-none"
                        {...register(`addons.${index}.price`, {
                          setValueAs: requiredNumber,
                        })}
                      />
                    </div>
                    <FieldError
                      message={errors.addons?.[index]?.price?.message}
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-end justify-between gap-3">
                  <div className="flex flex-col gap-1.5">
                    <Label className="text-xs text-white/50">
                      Max per order
                    </Label>
                    <Input
                      type="number"
                      min="1"
                      step="1"
                      className={cn(inputClass, "w-28")}
                      {...register(`addons.${index}.maxQuantity`, {
                        setValueAs: requiredNumber,
                      })}
                    />
                    <FieldError
                      message={errors.addons?.[index]?.maxQuantity?.message}
                    />
                  </div>

                  <button
                    type="button"
                    onClick={() => addons.remove(index)}
                    className="flex items-center gap-1.5 text-xs text-white/50 transition-colors hover:text-red-400"
                  >
                    <HugeiconsIcon icon={Cancel01Icon} className="size-3.5" />
                    Remove add-on
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}

        {typeof errors.addons?.message === "string" && (
          <FieldError message={errors.addons.message} />
        )}
      </Section>
      )}

      <Section
        title="Shipping"
        description="Parcel weight, recorded when arranging delivery with a courier."
      >
        <SwitchRow
          control={control}
          name="requiresShipping"
          label="This is a physical product"
          hint="Turn off for digital goods and services that need no delivery."
        />

        {requiresShipping && (
          <div className="flex max-w-xs flex-col gap-2">
            <Label htmlFor="weightGrams" className="text-white">
              Weight in grams{" "}
              <span className="font-normal text-white/35">(optional)</span>
            </Label>
            <Input
              id="weightGrams"
              type="number"
              min="0"
              step="1"
              placeholder="450"
              aria-invalid={Boolean(errors.weightGrams)}
              className={inputClass}
              {...register("weightGrams", { setValueAs: emptyToNull })}
            />
            <FieldError message={errors.weightGrams?.message} />
          </div>
        )}

        <SwitchRow
          control={control}
          name="taxable"
          label="Charge tax on this product"
          hint="Recorded on the product. Tax is not calculated at checkout yet."
        />
      </Section>

      <Section
        title="Search listing"
        description="How the product appears in search results and link previews. Left blank, the product and store names are used."
      >
        <div className="flex flex-col gap-2">
          <Label htmlFor="metaTitle" className="text-white">
            Meta title
          </Label>
          <Input
            id="metaTitle"
            type="text"
            maxLength={70}
            placeholder="Noise Cancelling Headphones | Sonic One"
            aria-invalid={Boolean(errors.metaTitle)}
            className={inputClass}
            {...register("metaTitle")}
          />
          <p className="text-xs text-white/40">
            Around 60 characters show in search results.
          </p>
          <FieldError message={errors.metaTitle?.message} />
        </div>

        <div className="flex flex-col gap-2">
          <Label htmlFor="metaDescription" className="text-white">
            Meta description
          </Label>
          <Textarea
            id="metaDescription"
            rows={3}
            maxLength={320}
            placeholder="Immersive noise cancelling with 40-hour battery life. Delivery across Bangladesh."
            aria-invalid={Boolean(errors.metaDescription)}
            className="rounded-lg border-white/15 bg-white/[0.03] text-white placeholder:text-white/30 focus-visible:border-[#FF5C00] focus-visible:ring-[#FF5C00]/25"
            {...register("metaDescription")}
          />
          <p className="text-xs text-white/40">
            Around 155 characters show in search results.
          </p>
          <FieldError message={errors.metaDescription?.message} />
        </div>
      </Section>

      <Section
        title="Availability"
        description="Whether this product can be bought right now."
      >
        <div className="grid gap-2 sm:grid-cols-2">
          {AVAILABILITY_OPTIONS.map((option) => (
            <label
              key={option.value}
              className="flex cursor-pointer items-start gap-3 rounded-lg border border-white/10 bg-white/[0.02] p-3 transition-colors hover:border-white/20 has-checked:border-[#FF5C00]/50 has-checked:bg-[#FF5C00]/[0.06]"
            >
              <input
                type="radio"
                value={option.value}
                className="mt-1 size-4 accent-[#FF5C00]"
                {...register("availability")}
              />
              <span className="min-w-0">
                <span className="block text-sm font-medium text-white">
                  {option.label}
                </span>
                <span className="mt-0.5 block text-xs text-white/50">
                  {option.hint}
                </span>
              </span>
            </label>
          ))}
        </div>
      </Section>

      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="submit"
            disabled={busy}
            className="h-11 rounded-lg bg-[#FF5C00] px-8 text-sm font-semibold text-white transition-all hover:bg-[#FF6A1A] hover:shadow-[0_0_24px_rgba(255,92,0,0.35)] disabled:opacity-60"
          >
            {phase === "uploading"
              ? "Uploading images…"
              : phase === "saving"
                ? "Saving…"
                : "Save product"}
          </Button>

          <p className="text-xs text-white/40">
            {isDirty ? "Unsaved changes." : "All changes saved."}
          </p>
        </div>
      </div>
    </form>
  )
}

export default ProductForm
