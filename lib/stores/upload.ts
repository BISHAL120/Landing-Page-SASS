import type { ProductFormImageValues } from "@/lib/stores/schema"

/**
 * Uploads the images a form is holding in memory.
 *
 * Called at submit time rather than on selection. Uploading eagerly means every
 * image a merchant picks and then removes or replaces has already been paid for
 * in storage, with nothing referencing it — so the upload follows the save that
 * justifies it.
 *
 * Each file is POSTed to the app's own upload endpoint, which is the media
 * bucket's only writer: permission, the content type and both size limits are
 * checked there, once, before anything is stored. The bytes are the request body
 * and the ids are query parameters, so the endpoint can refuse an oversized body
 * without reading it.
 */

export type UploadResult =
  | { ok: true; paths: Map<string, string> }
  /** `uploadedPaths` are the ones that succeeded before the failure. */
  | { ok: false; error: string; uploadedPaths: string[] }

export async function uploadPendingImages(
  workspaceId: string,
  storeId: string,
  images: ProductFormImageValues[],
  onProgress?: (completed: number, total: number) => void
): Promise<UploadResult> {
  const pending = images.filter(
    (image): image is ProductFormImageValues & { file: File } =>
      image.file !== null
  )

  if (pending.length === 0) {
    return { ok: true, paths: new Map() }
  }

  const paths = new Map<string, string>()
  const query = new URLSearchParams({ workspaceId, storeId })

  for (const [index, image] of pending.entries()) {
    let response: Response

    try {
      response = await fetch(`/api/v1/media/upload?${query}`, {
        method: "POST",
        // The file's own type, which the endpoint validates against the accepted
        // list. It is also what keeps this out of reach of a cross-origin form
        // post: no image type is a CORS-simple content type.
        headers: { "Content-Type": image.file.type },
        body: image.file,
      })
    } catch {
      return {
        ok: false,
        error: `Could not upload ${image.file.name}. Check your connection and try again.`,
        uploadedPaths: [...paths.values()],
      }
    }

    if (!response.ok) {
      // The endpoint's messages are written for the merchant (the plan's limit,
      // the workspace's allowance, a missing permission), so they are surfaced
      // as they are and only replaced when the body is not the shape we expect.
      const body = (await response
        .json()
        .catch(() => null)) as { error?: unknown } | null

      return {
        ok: false,
        error:
          typeof body?.error === "string"
            ? body.error
            : `Could not upload ${image.file.name}. Try again.`,
        uploadedPaths: [...paths.values()],
      }
    }

    const body = (await response
      .json()
      .catch(() => null)) as { storagePath?: unknown } | null

    if (typeof body?.storagePath !== "string") {
      return {
        ok: false,
        error: `Could not upload ${image.file.name}. Try again.`,
        uploadedPaths: [...paths.values()],
      }
    }

    paths.set(image.id, body.storagePath)
    onProgress?.(index + 1, pending.length)
  }

  return { ok: true, paths }
}
