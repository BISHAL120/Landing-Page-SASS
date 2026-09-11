import { createImageUploadTicket } from "@/lib/stores/actions"
import { PRODUCT_IMAGES_BUCKET } from "@/lib/stores/images"
import type { ProductFormImageValues } from "@/lib/stores/schema"

/**
 * Uploads the images a form is holding in memory.
 *
 * Called at submit time rather than on selection. Uploading eagerly means every
 * image a merchant picks and then removes or replaces has already been paid for
 * in storage, with nothing referencing it — so the upload follows the save that
 * justifies it.
 *
 * The signed URL is minted server-side, where the plan's size limit is enforced;
 * the file itself goes straight from the browser to storage and never passes
 * through a Server Action body.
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

  // Imported lazily so the browser client stays out of the server bundle.
  const { createClient } = await import("@/lib/supabase/client")
  const supabase = createClient()

  const paths = new Map<string, string>()

  for (const [index, image] of pending.entries()) {
    const ticket = await createImageUploadTicket(workspaceId, storeId, {
      filename: image.file.name,
      contentType: image.file.type,
      size: image.file.size,
    })

    if (!ticket.ok) {
      return {
        ok: false,
        error: ticket.error,
        uploadedPaths: [...paths.values()],
      }
    }

    const { error } = await supabase.storage
      .from(PRODUCT_IMAGES_BUCKET)
      .uploadToSignedUrl(ticket.path, ticket.token, image.file, {
        contentType: image.file.type,
      })

    if (error) {
      return {
        ok: false,
        error: `Could not upload ${image.file.name}. Try again.`,
        uploadedPaths: [...paths.values()],
      }
    }

    paths.set(image.id, ticket.path)
    onProgress?.(index + 1, pending.length)
  }

  return { ok: true, paths }
}
