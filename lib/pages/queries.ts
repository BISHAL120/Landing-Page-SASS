import { createClient } from "@/lib/supabase/server"
import type { Database } from "@/lib/supabase/types"
import { EMPTY_SETTINGS, type StorefrontData } from "@/lib/sections/context"
import { createEmptyDocument } from "@/lib/sections/starter"
import type { StoreDetail } from "@/lib/stores/queries"

import type { DraftState, PublicationSummary } from "./schema"

/**
 * Reads for the page editor.
 *
 * Everything here runs as the signed-in member under RLS, which is the opposite
 * of the storefront's read path: the editor is allowed to see drafts, the public
 * resolver is not.
 */

export type PageEditorState = {
  pageId: string
  draft: DraftState
  publications: PublicationSummary[]
}

export function emptyDraft(): DraftState {
  return { document: createEmptyDocument(), revision: 0, updatedAt: null }
}

/**
 * The page, its draft and its publication history.
 *
 * A missing page is not an error: it returns an empty draft so the editor opens
 * on a blank page rather than failing. In practice a page always exists, because
 * create_store creates one and the backfill migration covered the older stores.
 */
export async function getPageEditorState(
  workspaceId: string,
  storeId: string
): Promise<PageEditorState> {
  const supabase = await createClient()

  const { data: page, error: pageError } = await supabase
    .from("pages")
    .select(
      "id, current_publication_id, page_drafts(document, revision, updated_at)"
    )
    .eq("workspace_id", workspaceId)
    .eq("store_id", storeId)
    .eq("key", "main")
    .maybeSingle()

  // An error used to be indistinguishable from "no page": the editor opened
  // blank, and the next autosave then wrote that blank document over the stored
  // draft from revision 0. Failing the render is the only safe answer.
  if (pageError) {
    throw new Error("Could not load this page. Please try again.")
  }

  if (!page) {
    return { pageId: "", draft: emptyDraft(), publications: [] }
  }

  const draftRow = Array.isArray(page.page_drafts)
    ? page.page_drafts[0]
    : page.page_drafts

  const { data: publications, error: publicationsError } = await supabase
    .from("publications")
    .select(
      "id, revision_id, sequence, kind, published_at, retired_at, published_by"
    )
    .eq("page_id", page.id)
    .order("sequence", { ascending: false })
    .limit(20)

  // Shown as "no versions yet" before, which reads as lost history.
  if (publicationsError) {
    throw new Error("Could not load the version history. Please try again.")
  }

  const publishedBy = new Map<string, string>()

  const authorIds = [
    ...new Set(
      (publications ?? [])
        .map((row) => row.published_by)
        .filter((id): id is string => Boolean(id))
    ),
  ]

  if (authorIds.length > 0) {
    const { data: profiles } = await supabase
      .from("profiles")
      .select("id, full_name")
      .in("id", authorIds)

    for (const profile of profiles ?? []) {
      publishedBy.set(profile.id, profile.full_name ?? "")
    }
  }

  return {
    pageId: page.id,
    draft: draftRow
      ? {
          document: draftRow.document,
          revision: draftRow.revision,
          updatedAt: draftRow.updated_at,
        }
      : emptyDraft(),
    publications: (publications ?? []).map((row) => ({
      id: row.id,
      revisionId: row.revision_id,
      sequence: row.sequence,
      kind: row.kind as "PUBLISH" | "ROLLBACK",
      publishedAt: row.published_at,
      retiredAt: row.retired_at,
      publishedBy: row.published_by
        ? (publishedBy.get(row.published_by) ?? null)
        : null,
      isLive: row.id === page.current_publication_id,
    })),
  }
}

/**
 * Adapts the store query to the shape sections read.
 *
 * The editor renders the same components as the storefront, so it needs the same
 * context object. Building it here from data the page already fetched avoids a
 * second query and keeps the two paths feeding sections identical shapes.
 */
export function toStorefrontData(
  detail: StoreDetail,
  hostname: string
): StorefrontData {
  const { store, product, settings, images, variants } = detail

  return {
    storeName: store.name,
    storeSubdomain: store.subdomain,
    storeCurrency: store.currency,
    hostname,
    settings: settings
      ? {
          tagline: settings.tagline ?? "",
          description: settings.description ?? "",
          contactEmail: settings.contact_email ?? "",
          supportUrl: settings.support_url ?? "",
          seoTitle: settings.seo_title ?? "",
          seoDescription: settings.seo_description ?? "",
        }
      : EMPTY_SETTINGS,
    product: product
      ? {
          title: product.title,
          summary: product.summary ?? "",
          description: product.description ?? "",
          priceMinor: product.price_minor,
          compareAtPriceMinor: product.compare_at_price_minor,
          currency: product.currency,
          availability: product.availability,
          // Only active options, matching what the resolver returns for a live
          // storefront. The preview has to offer the same choices the real page
          // will, or a merchant approves a page they cannot actually buy from.
          variants: variants
            .filter((variant) => variant.is_active)
            .map((variant) => ({
              id: variant.id,
              name: variant.name,
              priceMinor: variant.price_minor,
              compareAtPriceMinor: variant.compare_at_price_minor,
            })),
        }
      : null,
    // `is_primary` is already set on the first image by the product save.
    images: images.map((image) => ({
      storagePath: image.storage_path,
      altText: image.alt_text ?? "",
      isPrimary: image.is_primary,
    })),
  }
}

/** Row aliases, kept here so callers do not reach into generated types. */
export type PageRow = Database["public"]["Tables"]["pages"]["Row"]
export type PageRevisionRow =
  Database["public"]["Tables"]["page_revisions"]["Row"]
export type PublicationRow = Database["public"]["Tables"]["publications"]["Row"]
