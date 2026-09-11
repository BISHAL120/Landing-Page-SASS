import { z } from "zod"

import { MAX_SECTIONS, PAGE_SCHEMA_VERSION } from "@/lib/sections/types"

/**
 * Structural validation of a page document.
 *
 * Deliberately shallow: it checks that the document is the right *shape*, not
 * that its sections mean anything. Whether `hero/split@1` exists, and whether a
 * section's props satisfy its schema, are registry questions answered by
 * lib/sections/validate.ts.
 *
 * The split matters because a draft must be storable while it is half-written.
 * Rejecting a save because a heading is empty would lose the merchant's work
 * over something they were in the middle of typing.
 */

export const sectionInstanceStateSchema = z.object({
  instanceId: z.string().min(1).max(64),
  component: z.string().min(1).max(64),
  variant: z.string().min(1).max(64),
  version: z.number().int().min(1).max(1000),
  props: z.record(z.string(), z.unknown()),
})

export const pageDocumentSchema = z
  .object({
    schemaVersion: z.number().int().min(1).max(PAGE_SCHEMA_VERSION),
    sections: z.array(sectionInstanceStateSchema).max(MAX_SECTIONS),
  })
  // `instanceId` is the React key and the handle every editor action uses
  // (`updateSection`, `removeSection`, reordering), so a duplicate would collide
  // keys and make one edit change two sections at once.
  .refine(
    (document) =>
      new Set(document.sections.map((section) => section.instanceId)).size ===
      document.sections.length,
    {
      message: "Two sections share the same id",
      path: ["sections"],
    }
  )

export type ValidatedPageDocument = z.infer<typeof pageDocumentSchema>

/** What the editor holds: the document plus the revision it was loaded at. */
export type DraftState = {
  document: unknown
  revision: number
  updatedAt: string | null
}

export type PublicationSummary = {
  id: string
  revisionId: string
  sequence: number
  kind: "PUBLISH" | "ROLLBACK"
  publishedAt: string
  retiredAt: string | null
  publishedBy: string | null
  /** Whether this is the version the public storefront is serving. */
  isLive: boolean
}
