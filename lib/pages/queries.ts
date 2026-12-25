import { getCurrentUser } from "@/lib/auth/session"
import { withTenantTransaction } from "@/lib/db/tenant"
import { EMPTY_SETTINGS, type StorefrontData } from "@/lib/sections/context"
import { createEmptyDocument } from "@/lib/sections/starter"
import type { StoreDetail } from "@/lib/stores/queries"

import {
  getPageEditorPageFromDb,
  listProfileNamesFromDb,
  listPublicationsForPageFromDb,
} from "./repository"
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
  const user = await getCurrentUser()

  if (!user) {
    return { pageId: "", draft: emptyDraft(), publications: [] }
  }

  let page: Awaited<ReturnType<typeof getPageEditorPageFromDb>>

  try {
    page = await withTenantTransaction(
      { userId: user.id, workspaceId, actor: "user" },
      (client) => getPageEditorPageFromDb(client, workspaceId, storeId)
    )
  } catch {
    // An error used to be indistinguishable from "no page": the editor opened
    // blank, and the next autosave then wrote that blank document over the stored
    // draft from revision 0. Failing the render is the only safe answer.
    throw new Error("Could not load this page. Please try again.")
  }

  if (!page) {
    return { pageId: "", draft: emptyDraft(), publications: [] }
  }

  let publications: Awaited<ReturnType<typeof listPublicationsForPageFromDb>>

  try {
    publications = await withTenantTransaction(
      { userId: user.id, workspaceId, actor: "user" },
      (client) => listPublicationsForPageFromDb(client, page.id)
    )
  } catch {
    // Shown as "no versions yet" before, which reads as lost history.
    throw new Error("Could not load the version history. Please try again.")
  }

  const authorIds = [
    ...new Set(
      publications
        .map((row) => row.publishedById)
        .filter((id): id is string => Boolean(id))
    ),
  ]

  let publishedBy = new Map<string, string>()

  if (authorIds.length > 0) {
    publishedBy = await withTenantTransaction(
      { userId: user.id, workspaceId, actor: "user" },
      (client) => listProfileNamesFromDb(client, authorIds)
    ).catch(() => new Map<string, string>())
  }

  return {
    pageId: page.id,
    draft: page.draft
      ? {
          document: page.draft.document,
          revision: page.draft.revision,
          updatedAt: page.draft.updatedAt,
        }
      : emptyDraft(),
    publications: publications.map((row) => ({
      id: row.id,
      revisionId: row.revisionId,
      sequence: row.sequence,
      kind: row.kind,
      publishedAt: row.publishedAt,
      retiredAt: row.retiredAt,
      publishedBy: row.publishedById
        ? (publishedBy.get(row.publishedById) ?? null)
        : null,
      isLive: row.id === page.currentPublicationId,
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
          whatsappNumber: settings.whatsapp_number ?? "",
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

type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type PublicationKind = "PUBLISH" | "ROLLBACK"

/** Row aliases, kept local so callers do not depend on generated types. */
export type PageRow = {
  id: string
  workspace_id: string
  store_id: string
  key: string
  current_publication_id: string | null
  created_at: string
  updated_at: string
}

export type PageRevisionRow = {
  id: string
  workspace_id: string
  store_id: string
  page_id: string
  document: Json
  schema_version: number
  content_hash: string
  source_draft_revision: number | null
  created_by: string | null
  created_at: string
}

export type PublicationRow = {
  id: string
  workspace_id: string
  store_id: string
  page_id: string
  revision_id: string
  sequence: number
  kind: PublicationKind
  published_by: string | null
  published_at: string
  retired_at: string | null
}
