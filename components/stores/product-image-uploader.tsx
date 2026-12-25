"use client"

import { useEffect, useRef } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import { toast } from "sonner"
import {
  ArrowLeft01Icon,
  ArrowRight01Icon,
  Cancel01Icon,
  Image01Icon,
} from "@hugeicons/core-free-icons"

import { Button } from "@/components/ui/button"
import { randomClientId } from "@/lib/client-id"
import { cn } from "@/lib/utils"
import {
  ALLOWED_IMAGE_TYPES,
  formatImageSize,
  productImageUrl,
} from "@/lib/stores/images"
import {
  MAX_PRODUCT_IMAGES,
  type ProductFormImageValues,
} from "@/lib/stores/schema"

/**
 * Picks and arranges product images, without uploading them.
 *
 * Selecting a file only stages it: the bytes stay in memory behind a local
 * preview until the surrounding form is submitted. That is what stops a merchant
 * who changes their mind three times from leaving three orphaned objects in
 * storage, each one already paid for and referenced by nothing.
 *
 * Previews are object URLs, which the browser holds until told otherwise, so
 * each one is revoked on removal and again on unmount.
 */
export function ProductImageUploader({
  images,
  onChange,
  maxBytes,
  disabled,
  isSubmitting,
}: {
  images: ProductFormImageValues[]
  onChange: (images: ProductFormImageValues[]) => void
  /**
   * Already resolved by the caller, so the picker and the server reject exactly
   * the same files instead of disagreeing about which limit applies.
   */
  maxBytes: number
  disabled?: boolean
  isSubmitting?: boolean
}) {
  const inputRef = useRef<HTMLInputElement>(null)

  // Every object URL this component has handed out, so unmount can release
  // them. A ref because it exists only for cleanup — nothing reads it while
  // rendering, which would not re-run anyway.
  const createdUrls = useRef(new Set<string>())

  // Accumulated in an effect rather than during render: refs must not be written
  // while rendering.
  useEffect(() => {
    for (const image of images) {
      if (image.previewUrl) {
        createdUrls.current.add(image.previewUrl)
      }
    }
  }, [images])

  useEffect(() => {
    const urls = createdUrls.current

    return () => {
      for (const url of urls) {
        URL.revokeObjectURL(url)
      }

      urls.clear()
    }
  }, [])

  const atCapacity = images.length >= MAX_PRODUCT_IMAGES
  const pendingCount = images.filter((image) => image.file !== null).length

  function handleFiles(files: FileList | null) {
    if (!files || files.length === 0) {
      return
    }

    const room = MAX_PRODUCT_IMAGES - images.length
    const selected = Array.from(files)

    if (selected.length > room) {
      toast.error(
        room === 0
          ? `You can add up to ${MAX_PRODUCT_IMAGES} images`
          : `Only ${room} more ${room === 1 ? "image" : "images"} could be added`,
        { description: "The rest were skipped." }
      )
    }

    const accepted: ProductFormImageValues[] = []
    // Grouped by reason so a multi-file drop produces one clear message per
    // problem rather than a wall of stacked toasts.
    const tooLarge: File[] = []
    const wrongType: string[] = []

    for (const file of selected.slice(0, room)) {
      if (!(ALLOWED_IMAGE_TYPES as readonly string[]).includes(file.type)) {
        wrongType.push(file.name)
        continue
      }

      if (file.size > maxBytes) {
        tooLarge.push(file)
        continue
      }

      accepted.push({
        id: randomClientId(),
        altText: "",
        storagePath: null,
        file,
        previewUrl: URL.createObjectURL(file),
      })
    }

    if (tooLarge.length > 0) {
      toast.error(
        `Select ${tooLarge.length === 1 ? "an image" : "images"} under ${formatImageSize(maxBytes)}`,
        {
          description: tooLarge
            .map((file) => `${file.name} is ${formatImageSize(file.size)}`)
            .join("\n"),
        }
      )
    }

    if (wrongType.length > 0) {
      toast.error("Select a PNG, JPEG, WebP or AVIF image", {
        description: wrongType.join("\n"),
      })
    }

    if (accepted.length > 0) {
      onChange([...images, ...accepted])
    }

    if (inputRef.current) {
      inputRef.current.value = ""
    }
  }

  function move(index: number, direction: -1 | 1) {
    const target = index + direction

    if (target < 0 || target >= images.length) {
      return
    }

    const next = [...images]
    ;[next[index], next[target]] = [next[target], next[index]]
    onChange(next)
  }

  function remove(index: number) {
    const removed = images[index]

    // Release the preview now rather than waiting for unmount: the entry is gone
    // and nothing will reference it again.
    if (removed.previewUrl) {
      URL.revokeObjectURL(removed.previewUrl)
      createdUrls.current.delete(removed.previewUrl)
    }

    onChange(images.filter((_, position) => position !== index))
  }

  function setAltText(index: number, altText: string) {
    onChange(
      images.map((image, position) =>
        position === index ? { ...image, altText } : image
      )
    )
  }

  function previewSrc(image: ProductFormImageValues): string {
    return image.storagePath
      ? productImageUrl(image.storagePath)
      : (image.previewUrl ?? "")
  }

  return (
    <div className="flex flex-col gap-4">
      <div
        onDragOver={(event) => {
          if (!disabled && !atCapacity) {
            event.preventDefault()
          }
        }}
        onDrop={(event) => {
          if (disabled || atCapacity) {
            return
          }
          event.preventDefault()
          handleFiles(event.dataTransfer.files)
        }}
        className={cn(
          "flex flex-col items-center gap-3 rounded-xl border border-dashed px-6 py-8 text-center transition-colors",
          atCapacity || disabled
            ? "border-white/10 opacity-60"
            : "border-white/20 hover:border-[#FF5C00]/50"
        )}
      >
        <span className="flex size-11 items-center justify-center rounded-lg border border-[#FF5C00]/40 bg-[#FF5C00]/10">
          <HugeiconsIcon icon={Image01Icon} className="size-5 text-[#FF5C00]" />
        </span>

        <div>
          <p className="text-sm text-white/70">
            Drag images here, or choose files
          </p>
          <p className="mt-1 text-xs text-white/40">
            PNG, JPEG, WebP or AVIF. Up to {MAX_PRODUCT_IMAGES} images, and the
            first one is used as the main image.
          </p>
          <p className="mt-1 text-xs text-white/40">
            {formatImageSize(maxBytes)} maximum per image.
          </p>
        </div>

        <input
          ref={inputRef}
          type="file"
          accept={ALLOWED_IMAGE_TYPES.join(",")}
          multiple
          disabled={disabled || atCapacity}
          onChange={(event) => handleFiles(event.target.files)}
          className="sr-only"
        />

        <Button
          type="button"
          variant="outline"
          disabled={disabled || atCapacity}
          onClick={() => inputRef.current?.click()}
          className="h-9 rounded-lg border-white/15 bg-transparent text-sm text-white/80 hover:bg-white/5 hover:text-white"
        >
          {atCapacity ? "Image limit reached" : "Choose images"}
        </Button>
      </div>

      {pendingCount > 0 && (
        <p className="text-xs text-white/45">
          {pendingCount === 1
            ? "1 image will upload when you save."
            : `${pendingCount} images will upload when you save.`}
          {isSubmitting && " Uploading now…"}
        </p>
      )}

      {images.length > 0 && (
        <ul className="flex flex-col gap-3">
          {images.map((image, index) => (
            <li
              key={image.id}
              className="flex flex-col gap-3 rounded-xl border border-white/10 bg-white/[0.02] p-3 sm:flex-row sm:items-start"
            >
              <div className="relative size-20 shrink-0 overflow-hidden rounded-lg border border-white/10 bg-[#0d0d0d]">
                {/* A plain img: the storage host differs per environment, so
                    next/image would need a remotePattern that cannot be static.
                    A pending image is a local object URL, which next/image
                    cannot optimise anyway. */}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={previewSrc(image)}
                  alt={image.altText}
                  className="absolute inset-0 h-full w-full object-cover"
                />
                {index === 0 && (
                  <span className="absolute inset-x-0 bottom-0 bg-[#FF5C00] py-0.5 text-center text-[10px] font-semibold text-white">
                    Main
                  </span>
                )}
                {image.file && (
                  <span className="absolute inset-x-0 top-0 bg-black/70 py-0.5 text-center text-[10px] font-medium text-white/80">
                    Not uploaded
                  </span>
                )}
              </div>

              <div className="flex min-w-0 flex-1 flex-col gap-2">
                <label className="flex flex-col gap-1">
                  <span className="text-xs text-white/50">
                    Alt text (describes the image for screen readers and search)
                  </span>
                  <input
                    type="text"
                    value={image.altText}
                    disabled={disabled}
                    onChange={(event) => setAltText(index, event.target.value)}
                    placeholder="Noise cancelling headphones, side view"
                    className="h-9 rounded-lg border border-white/15 bg-white/[0.03] px-3 text-sm text-white outline-none placeholder:text-white/30 focus:border-[#FF5C00] focus:ring-3 focus:ring-[#FF5C00]/25 disabled:opacity-60"
                  />
                </label>
              </div>

              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  disabled={disabled || index === 0}
                  onClick={() => move(index, -1)}
                  aria-label="Move image earlier"
                  className="flex size-8 items-center justify-center rounded-lg text-white/50 transition-colors hover:bg-white/5 hover:text-white disabled:opacity-25"
                >
                  <HugeiconsIcon icon={ArrowLeft01Icon} className="size-4" />
                </button>
                <button
                  type="button"
                  disabled={disabled || index === images.length - 1}
                  onClick={() => move(index, 1)}
                  aria-label="Move image later"
                  className="flex size-8 items-center justify-center rounded-lg text-white/50 transition-colors hover:bg-white/5 hover:text-white disabled:opacity-25"
                >
                  <HugeiconsIcon icon={ArrowRight01Icon} className="size-4" />
                </button>
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => remove(index)}
                  aria-label="Remove image"
                  className="flex size-8 items-center justify-center rounded-lg text-white/50 transition-colors hover:bg-red-500/10 hover:text-red-400 disabled:opacity-25"
                >
                  <HugeiconsIcon icon={Cancel01Icon} className="size-4" />
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
