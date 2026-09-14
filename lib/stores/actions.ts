"use server"

import { revalidatePath, revalidateTag } from "next/cache"
import { z } from "zod"

import { getLimit } from "@/lib/entitlements/service"
import { requireUser } from "@/lib/auth/session"
import { hasPermission } from "@/lib/permissions"
import { STOREFRONT_CACHE_TAG } from "@/lib/storefront/resolve"
import {
  PRODUCT_IMAGES_BUCKET,
  effectiveImageLimit,
  formatImageSize,
} from "@/lib/stores/images"
import {
  toAddonPayload,
  toImagePayload,
  toProductPayload,
  toVariantPayload,
} from "@/lib/stores/payloads"
import {
  MAX_PRODUCT_IMAGES,
  RESERVED_SUBDOMAINS,
  createStoreSchema,
  imageUploadRequestSchema,
  productSchema,
  storeSettingsSchema,
  storeSubdomainSchema,
  type StoreSettingsValues,
} from "@/lib/stores/schema"
import { createClient } from "@/lib/supabase/server"
import { getMembership, requireWorkspaceBySlug } from "@/lib/tenancy/router"

export type CreateStoreResult =
  | { ok: true; storeId: string; subdomain: string }
  | { ok: false; error: string; field?: "name" | "subdomain" | "currency" }

/** Postgres unique-violation. */
const UNIQUE_VIOLATION = "23505"
/** Usage limit reached, raised by reserve_usage. */
const LIMIT_EXCEEDED = "P0003"
const NOT_GRANTED = "P0005"

/**
 * Extension per accepted MIME type.
 *
 * Derived from the validated content type rather than the uploaded filename,
 * which is attacker-controlled and could otherwise land an `.html` or `.svg`
 * object in a public bucket.
 */
const EXTENSION_BY_TYPE: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/avif": "avif",
}

export type SaveStoreSettingsResult = { ok: true } | { ok: false; error: string }

/**
 * Saves a store's public-facing settings (requirement 11.3).
 *
 * The storefront reads these - the footer's contact block, the page's SEO
 * metadata and tagline - so the change has to invalidate the cached storefront
 * resolution, not only the dashboard page.
 *
 * Authorization is `requireWorkspaceBySlug(slug, "store.manage")`, and the
 * update is scoped to the workspace as well as the store so RLS is a backstop
 * rather than the only check.
 */
export async function saveStoreSettings(input: {
  workspaceSlug: string
  storeId: string
  values: StoreSettingsValues
}): Promise<SaveStoreSettingsResult> {
  const { workspace } = await requireWorkspaceBySlug(
    input.workspaceSlug,
    "store.manage"
  )

  const parsed = storeSettingsSchema.safeParse(input.values)

  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues[0]?.message ?? "Check the form and try again.",
    }
  }

  // An empty input means "nothing set", not the empty string - the columns are
  // nullable and the storefront treats null and "" differently for `||`.
  const blankToNull = (value: string | undefined) =>
    value && value.trim().length > 0 ? value.trim() : null

  const supabase = await createClient()

  const { error } = await supabase
    .from("store_settings")
    .update({
      tagline: blankToNull(parsed.data.tagline),
      description: blankToNull(parsed.data.description),
      contact_email: blankToNull(parsed.data.contactEmail),
      support_url: blankToNull(parsed.data.supportUrl),
      seo_title: blankToNull(parsed.data.seoTitle),
      seo_description: blankToNull(parsed.data.seoDescription),
      analytics_consent_mode: parsed.data.analyticsConsentMode,
    })
    .eq("store_id", input.storeId)
    .eq("workspace_id", workspace.id)

  if (error) {
    console.error("[stores] could not save the settings:", error.message)
    return { ok: false, error: "Could not save the settings. Try again." }
  }

  revalidatePath(
    `/dashboard/${input.workspaceSlug}/stores/${input.storeId}/settings`
  )
  revalidatePath(`/dashboard/${input.workspaceSlug}/stores/${input.storeId}`)
  revalidateTag(STOREFRONT_CACHE_TAG, { expire: 0 })

  return { ok: true }
}

/**
 * Creates a store inside a workspace.
 *
 * All the work happens in the `create_store` database function so the store,
 * its settings, its subdomain mapping and its plan-quota reservation are one
 * transaction. A store that consumed a slot but was never created would be
 * worse than a failed request: the workspace silently loses quota.
 */
export async function createStore(
  workspaceId: string,
  input: unknown
): Promise<CreateStoreResult> {
  const user = await requireUser()

  // Confirmed before the database call so the common "not allowed" case comes
  // back as a readable message rather than a raised exception. The permission is
  // checked as well as the membership: STAFF holds neither store.create nor
  // store.manage, so a truthiness check let them reach a call the database then
  // refused with an opaque error.
  const membership = await getMembership(workspaceId, user.id)

  if (!membership) {
    return { ok: false, error: "You do not have access to this workspace." }
  }

  if (!hasPermission(membership.role, "store.create")) {
    return {
      ok: false,
      error: "You do not have permission to create stores in this workspace.",
    }
  }

  const parsed = createStoreSchema.safeParse(input)

  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const field = issue?.path[0]

    return {
      ok: false,
      error: issue?.message ?? "Check the details and try again.",
      field: field === "subdomain" || field === "currency" ? field : "name",
    }
  }

  const supabase = await createClient()

  const { data, error } = await supabase.rpc("create_store", {
    target_workspace_id: workspaceId,
    store_name: parsed.data.name,
    store_subdomain: parsed.data.subdomain,
    store_currency: parsed.data.currency,
  })

  if (error) {
    if (error.code === UNIQUE_VIOLATION) {
      return {
        ok: false,
        error: "That web address is already taken. Try another.",
        field: "subdomain",
      }
    }

    // The plan limit is the single most likely failure here, so it gets a
    // message that says what to do about it rather than a generic apology.
    if (error.code === LIMIT_EXCEEDED || error.code === NOT_GRANTED) {
      return {
        ok: false,
        error: "Your plan's store limit has been reached. Upgrade to add more.",
      }
    }

    return { ok: false, error: "Could not create the store. Try again." }
  }

  // The store lists and the overview both read this workspace's stores; the
  // next navigation should see the new one rather than a cached render.
  revalidatePath("/dashboard")

  return { ok: true, storeId: data.id, subdomain: data.subdomain }
}

export type ImageUploadTicket =
  | { ok: true; path: string; token: string; publicUrl: string }
  | { ok: false; error: string }

/**
 * Issues a short-lived signed upload URL for one product image.
 *
 * The browser uploads straight to storage, so this is the only place the plan's
 * file-size limit can be enforced — the bucket's own ceiling is the maximum
 * across all plans. Permission is also checked by the storage policies, but
 * checking here turns an opaque storage error into a readable message.
 */
export async function createImageUploadTicket(
  workspaceId: string,
  storeId: string,
  input: unknown
): Promise<ImageUploadTicket> {
  const user = await requireUser()
  const membership = await getMembership(workspaceId, user.id)

  if (!membership) {
    return { ok: false, error: "You do not have access to this workspace." }
  }

  if (!hasPermission(membership.role, "store.manage")) {
    return {
      ok: false,
      error: "You do not have permission to upload images here.",
    }
  }

  const parsed = imageUploadRequestSchema.safeParse(input)

  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues[0]?.message ?? "That file cannot be uploaded.",
    }
  }

  const planLimit = await getLimit(workspaceId, "media.max_file_bytes")
  const maxBytes = effectiveImageLimit(planLimit)

  if (parsed.data.size > maxBytes) {
    return {
      ok: false,
      error: `Select an image under ${formatImageSize(maxBytes)}. ${parsed.data.filename} is ${formatImageSize(parsed.data.size)}.`,
    }
  }

  const supabase = await createClient()

  // The store must belong to this workspace before a path is minted for it.
  const { data: store } = await supabase
    .from("stores")
    .select("id")
    .eq("workspace_id", workspaceId)
    .eq("id", storeId)
    .maybeSingle()

  if (!store) {
    return { ok: false, error: "That store no longer exists." }
  }

  // The plan's total allowance, checked against what the workspace already
  // holds. The declared size can be understated, so this is a fail-fast
  // courtesy; saveProduct() re-measures the real objects before recording them
  // and is the check that actually holds.
  const storageLimit = await getLimit(workspaceId, "storage.bytes")

  if (storageLimit !== null) {
    const { data: used, error: usageError } = await supabase.rpc(
      "workspace_storage_bytes",
      { target_workspace_id: workspaceId }
    )

    if (
      !usageError &&
      typeof used === "number" &&
      used + parsed.data.size > storageLimit
    ) {
      return {
        ok: false,
        error: `This workspace has used ${formatImageSize(used)} of its ${formatImageSize(storageLimit)} storage. Remove some images or upgrade to upload more.`,
      }
    }
  }

  const extension = EXTENSION_BY_TYPE[parsed.data.contentType]

  // The workspace is the first path segment because the storage policies read
  // tenant identity from it; the random name stops one merchant enumerating
  // another's objects and avoids collisions.
  const path = `${workspaceId}/${storeId}/${crypto.randomUUID()}.${extension}`

  const { data, error } = await supabase.storage
    .from(PRODUCT_IMAGES_BUCKET)
    .createSignedUploadUrl(path)

  if (error || !data) {
    return { ok: false, error: "Could not start the upload. Try again." }
  }

  return {
    ok: true,
    path: data.path,
    token: data.token,
    publicUrl: supabase.storage
      .from(PRODUCT_IMAGES_BUCKET)
      .getPublicUrl(data.path).data.publicUrl,
  }
}

export type SaveProductResult =
  | { ok: true }
  | {
      ok: false
      error: string
      field?: "title" | "price" | "compareAtPrice" | "variants" | "addons"
    }

/**
 * Saves the product and everything attached to it.
 *
 * The database function does the writing so the product, its images, its
 * variants and its add-ons land together — a half-saved product would show the
 * merchant a form that disagrees with what they submitted.
 */
export async function saveProduct(
  workspaceId: string,
  storeId: string,
  input: unknown
): Promise<SaveProductResult> {
  const user = await requireUser()
  const membership = await getMembership(workspaceId, user.id)

  if (!membership) {
    return { ok: false, error: "You do not have access to this workspace." }
  }

  if (!hasPermission(membership.role, "store.manage")) {
    return {
      ok: false,
      error: "You do not have permission to edit this store.",
    }
  }

  const parsed = productSchema.safeParse(input)

  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const path = issue?.path[0]

    const field =
      path === "price" ||
      path === "compareAtPrice" ||
      path === "variants" ||
      path === "addons"
        ? path
        : "title"

    return {
      ok: false,
      error: issue?.message ?? "Check the details and try again.",
      field,
    }
  }

  const supabase = await createClient()

  // Read the current image paths first, so images the merchant removed can have
  // their storage objects deleted *after* the save succeeds. The other order
  // would delete files for a save that then failed.
  //
  // Scoped to this store via its product. Scoping by workspace alone would
  // treat every other store's images as "removed" and delete them, which is
  // silent data loss on any plan with more than one store.
  const { data: existingImages } = await supabase
    .from("product_images")
    .select("storage_path, products!inner(store_id)")
    .eq("workspace_id", workspaceId)
    .eq("products.store_id", storeId)

  const keptPaths = new Set(
    parsed.data.images.map((image) => image.storagePath)
  )
  const existingPaths = (existingImages ?? []).map((row) => row.storage_path)
  const newPaths = parsed.data.images
    .map((image) => image.storagePath)
    .filter((path) => !existingPaths.includes(path))
  const removedPaths = existingPaths.filter((path) => !keptPaths.has(path))

  // Measure the objects that are actually in storage before recording them.
  //
  // The size the browser declared when it asked for a signed URL is not
  // evidence — it can be understated — and a path can be supplied that was never
  // uploaded at all, which would leave the storefront pointing at nothing. This
  // is also the only place the plan's total storage allowance can be enforced,
  // because the browser uploads straight to storage rather than through here.
  const pathsToMeasure = [...new Set([...newPaths, ...removedPaths])]

  if (pathsToMeasure.length > 0) {
    const { data: measured, error: measureError } = await supabase.rpc(
      "image_object_bytes",
      {
        target_workspace_id: workspaceId,
        object_paths: pathsToMeasure,
      }
    )

    if (measureError) {
      return { ok: false, error: "Could not check the images. Try again." }
    }

    const bytesByPath = new Map(
      (measured ?? []).map((row) => [row.object_path, row.bytes])
    )

    const imageLimit = effectiveImageLimit(
      await getLimit(workspaceId, "media.max_file_bytes")
    )

    let addedBytes = 0

    for (const path of newPaths) {
      const bytes = bytesByPath.get(path)

      if (bytes === undefined) {
        return {
          ok: false,
          error: "An image upload did not finish. Try saving again.",
        }
      }

      if (bytes > imageLimit) {
        return {
          ok: false,
          error: `Select an image under ${formatImageSize(imageLimit)}.`,
        }
      }

      addedBytes += bytes
    }

    const storageLimit = await getLimit(workspaceId, "storage.bytes")

    if (storageLimit !== null) {
      const { data: used, error: usageError } = await supabase.rpc(
        "workspace_storage_bytes",
        { target_workspace_id: workspaceId }
      )

      // Fail closed: a quota that cannot be measured is not a quota.
      if (usageError || typeof used !== "number") {
        return {
          ok: false,
          error: "Could not check your storage usage. Try again.",
        }
      }

      const freedBytes = removedPaths.reduce(
        (total, path) => total + (bytesByPath.get(path) ?? 0),
        0
      )

      if (used - freedBytes + addedBytes > storageLimit) {
        return {
          ok: false,
          error: `That would take this workspace past its ${formatImageSize(storageLimit)} storage limit. Remove some images or upgrade.`,
        }
      }
    }
  }

  const { error } = await supabase.rpc("save_product", {
    target_workspace_id: workspaceId,
    target_store_id: storeId,
    product_data: toProductPayload(parsed.data),
    variants_data: parsed.data.variants.map(toVariantPayload),
    addons_data: parsed.data.addons.map(toAddonPayload),
    images_data: parsed.data.images.map(toImagePayload),
  })

  if (error) {
    // Permission and validation failures are raised by our own function, so
    // their messages are already written for the merchant.
    if (error.code === "42501") {
      return {
        ok: false,
        error: "You do not have permission to edit this store.",
      }
    }

    if (error.code === "22023") {
      return { ok: false, error: error.message }
    }

    return { ok: false, error: "Could not save the product. Try again." }
  }

  if (removedPaths.length > 0) {
    // Best effort: the database is already consistent, and a leftover object is
    // recoverable by a storage cleanup job in a way a missing image is not.
    await supabase.storage.from(PRODUCT_IMAGES_BUCKET).remove(removedPaths)
  }

  // The store detail and product list are rendered from this data.
  revalidatePath("/dashboard")

  return { ok: true }
}

/**
 * Deletes uploaded images.
 *
 * Exists because uploads now happen at submit time: if the upload succeeds and
 * the product save then fails, nothing references those objects and they would
 * sit in storage forever. The caller passes exactly the paths it uploaded in
 * this submission — never paths belonging to an already-saved product.
 *
 * The caller's word is not taken for that, though: paths are prefix-checked
 * against the workspace, validated as a bounded array, and any path still
 * referenced by a saved product is dropped. Without the last check an ADMIN
 * could delete the live images of a store they can reach simply by naming them.
 */
export async function deleteProductImages(
  workspaceId: string,
  storagePaths: unknown
): Promise<{ deleted: number }> {
  const user = await requireUser()
  const membership = await getMembership(workspaceId, user.id)

  if (!membership || !hasPermission(membership.role, "store.manage")) {
    return { deleted: 0 }
  }

  // A non-array, an oversized array or a non-string element all fail here
  // rather than reaching the storage client.
  const parsed = z
    .array(z.string().min(1).max(512))
    .max(MAX_PRODUCT_IMAGES)
    .safeParse(storagePaths)

  if (!parsed.success) {
    return { deleted: 0 }
  }

  // Scoped to the calling workspace by path prefix, so a caller cannot ask for
  // another tenant's objects. The storage policies enforce this too; failing
  // here means a bug rather than a security decision, so it is a skip not a throw.
  const prefix = `${workspaceId}/`
  const owned = parsed.data.filter((path) => path.startsWith(prefix))

  if (owned.length === 0) {
    return { deleted: 0 }
  }

  const supabase = await createClient()

  const { data: referenced } = await supabase
    .from("product_images")
    .select("storage_path")
    .eq("workspace_id", workspaceId)
    .in("storage_path", owned)

  const inUse = new Set((referenced ?? []).map((row) => row.storage_path))
  const orphaned = owned.filter((path) => !inUse.has(path))

  if (orphaned.length === 0) {
    return { deleted: 0 }
  }

  const { error } = await supabase.storage
    .from(PRODUCT_IMAGES_BUCKET)
    .remove(orphaned)

  return { deleted: error ? 0 : orphaned.length }
}

export type SubdomainAvailability =
  | "available"
  | "taken"
  /** A platform hostname the store may never claim. */
  | "reserved"
  /** The check itself could not be made; the name is neither promised nor refused. */
  | "unknown"

/**
 * Checks whether a store subdomain can be used.
 *
 * Goes through a SECURITY DEFINER function because the store already holding the
 * name is hidden from this user by RLS.
 *
 * The result is deliberately not a boolean. A transient failure used to be
 * reported as "Already taken", which told the merchant their name was gone and
 * disabled the submit button for a condition that was never checked.
 */
export async function checkSubdomainAvailability(
  subdomain: string
): Promise<SubdomainAvailability> {
  const candidate = subdomain.trim().toLowerCase()

  if ((RESERVED_SUBDOMAINS as readonly string[]).includes(candidate)) {
    return "reserved"
  }

  if (!storeSubdomainSchema.safeParse(candidate).success) {
    return "unknown"
  }

  const supabase = await createClient()

  const { data, error } = await supabase.rpc("store_subdomain_available", {
    candidate_subdomain: candidate,
  })

  if (error) {
    return "unknown"
  }

  return data === true ? "available" : "taken"
}
