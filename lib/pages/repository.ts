import { databaseError } from "@/lib/db/errors"
import {
  query,
  queryOne,
  rpc,
  rpcOne,
  rpcScalar,
  type QueryClient,
} from "@/lib/db/query"
import {
  toIsoString,
  toIsoStringOrNull,
  toNumberOrNull,
} from "@/lib/db/values"

export type PageDraftRecord = {
  document: unknown
  revision: number
  updatedAt: string | null
}

export type PageEditorPageRecord = {
  id: string
  currentPublicationId: string | null
  draft: PageDraftRecord | null
}

export type PublicationRecord = {
  id: string
  revisionId: string
  sequence: number
  kind: "PUBLISH" | "ROLLBACK"
  publishedAt: string
  retiredAt: string | null
  publishedById: string | null
}

type PageEditorPageRow = {
  id: string
  current_publication_id: string | null
  document: unknown
  revision: number | null
  updated_at: unknown
}

export async function getPageEditorPageFromDb(
  client: QueryClient,
  workspaceId: string,
  storeId: string
): Promise<PageEditorPageRecord | null> {
  const row = await queryOne<PageEditorPageRow>(
    client,
    `select p.id, p.current_publication_id,
            d.document, d.revision, d.updated_at
     from public.pages p
     left join public.page_drafts d
       on d.page_id = p.id
      and d.workspace_id = p.workspace_id
      and d.store_id = p.store_id
     where p.workspace_id = $1
       and p.store_id = $2
       and p.key = 'main'
     limit 1`,
    [workspaceId, storeId]
  )

  if (!row) {
    return null
  }

  return {
    id: row.id,
    currentPublicationId: row.current_publication_id ?? null,
    draft:
      row.revision === null || row.revision === undefined
        ? null
        : {
            document: row.document,
            revision: row.revision,
            updatedAt: toIsoStringOrNull(row.updated_at),
          },
  }
}

export type PageDraftSnapshot = {
  document: unknown
  revision: number
}

export async function getPageDraftDocumentFromDb(
  client: QueryClient,
  workspaceId: string,
  storeId: string
): Promise<PageDraftSnapshot | null> {
  const row = await queryOne<{ document: unknown; revision: number }>(
    client,
    `select document, revision
     from public.page_drafts
     where workspace_id = $1 and store_id = $2`,
    [workspaceId, storeId]
  )

  return row ?? null
}

type PublicationRow = {
  id: string
  revision_id: string
  sequence: number
  kind: string
  published_at: unknown
  retired_at: unknown
  published_by: string | null
}

export async function listPublicationsForPageFromDb(
  client: QueryClient,
  pageId: string
): Promise<PublicationRecord[]> {
  const rows = await query<PublicationRow>(
    client,
    `select id, revision_id, sequence, kind::text as kind,
            published_at, retired_at, published_by
     from public.publications
     where page_id = $1
     order by sequence desc
     limit 20`,
    [pageId]
  )

  return rows.map((row) => ({
    id: row.id,
    revisionId: row.revision_id,
    sequence: row.sequence,
    kind: row.kind === "ROLLBACK" ? "ROLLBACK" : "PUBLISH",
    publishedAt: toIsoString(row.published_at),
    retiredAt: toIsoStringOrNull(row.retired_at),
    publishedById: row.published_by ?? null,
  }))
}

export async function listProfileNamesFromDb(
  client: QueryClient,
  ids: string[]
): Promise<Map<string, string>> {
  if (ids.length === 0) {
    return new Map()
  }

  const rows = await query<{ id: string; full_name: string | null }>(
    client,
    `select id, full_name
     from public.profiles
     where id = any($1::uuid[])`,
    [ids]
  )

  return new Map(rows.map((row) => [row.id, row.full_name ?? ""]))
}

export type SavePageDraftResult =
  | { ok: true; revision: number }
  | { ok: false; code?: string; message: string }

export async function savePageDraftFromDb(
  client: QueryClient,
  input: {
    workspaceId: string
    storeId: string
    document: unknown
    expectedRevision: number
    schemaVersion: number
  }
): Promise<SavePageDraftResult> {
  try {
    const value = await rpcScalar<number | string>(
      client,
      "save_page_draft",
      [
        input.workspaceId,
        input.storeId,
        JSON.stringify(input.document),
        input.expectedRevision,
        input.schemaVersion,
      ]
    )

    const revision = toNumberOrNull(value)

    if (revision === null) {
      return { ok: false, message: "No revision was returned" }
    }

    return { ok: true, revision }
  } catch (error) {
    const info = databaseError(error)
    return { ok: false, code: info.code, message: info.message }
  }
}

export type PublishPageResult =
  | { ok: true; publication: { id: string; sequence: number } }
  | { ok: false; code?: string; message: string }

export async function publishPageFromDb(
  client: QueryClient,
  input: {
    workspaceId: string
    storeId: string
    expectedRevision: number
  }
): Promise<PublishPageResult> {
  try {
    const row = await rpcOne<{ id: string; sequence: number }>(
      client,
      "publish_page",
      [input.workspaceId, input.storeId, input.expectedRevision]
    )

    if (!row) {
      return { ok: false, message: "No publication was created" }
    }

    return {
      ok: true,
      publication: { id: row.id, sequence: row.sequence },
    }
  } catch (error) {
    const info = databaseError(error)
    return { ok: false, code: info.code, message: info.message }
  }
}

export type PageWriteResult =
  | { ok: true }
  | { ok: false; code?: string; message: string }

export async function rollbackPageFromDb(
  client: QueryClient,
  input: {
    workspaceId: string
    storeId: string
    revisionId: string
  }
): Promise<PageWriteResult> {
  try {
    await rpc(client, "rollback_page", [
      input.workspaceId,
      input.storeId,
      input.revisionId,
    ])

    return { ok: true }
  } catch (error) {
    const info = databaseError(error)
    return { ok: false, code: info.code, message: info.message }
  }
}

export async function unpublishPageFromDb(
  client: QueryClient,
  input: { workspaceId: string; storeId: string }
): Promise<PageWriteResult> {
  try {
    await rpc(client, "unpublish_page", [input.workspaceId, input.storeId])

    return { ok: true }
  } catch (error) {
    const info = databaseError(error)
    return { ok: false, code: info.code, message: info.message }
  }
}
