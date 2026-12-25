/**
 * What an image's bytes actually are.
 *
 * The declared content type is a claim, not a fact: a browser sets it from the
 * file's extension, and anything that is not a browser sets it to whatever it
 * likes. The upload endpoint therefore reads the first bytes and compares them
 * with the format the request named, so what gets stored and recorded is the file
 * type it really is.
 *
 * Only the four formats the platform accepts, and only their signature bytes -
 * enough to reject an HTML document or an SVG that has been labelled `image/png`.
 * This is not a decoder: it says nothing about whether the rest of the file is
 * intact, and it is not meant to.
 */

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

function startsWith(
  bytes: Uint8Array,
  signature: readonly number[],
  offset = 0
): boolean {
  if (bytes.length < offset + signature.length) {
    return false
  }

  for (let index = 0; index < signature.length; index += 1) {
    if (bytes[offset + index] !== signature[index]) {
      return false
    }
  }

  return true
}

/** Four ASCII characters, or "" when the file is too short to hold them. */
function ascii(bytes: Uint8Array, offset: number, length: number): string {
  if (bytes.length < offset + length) {
    return ""
  }

  return String.fromCharCode(...bytes.subarray(offset, offset + length))
}

/**
 * The image type the bytes are, or null when they are not an accepted one.
 *
 * Returns the MIME type rather than the extension so a caller can compare it with
 * what the request declared before deriving anything from it.
 */
export function sniffImageType(bytes: Uint8Array): string | null {
  if (startsWith(bytes, PNG_SIGNATURE)) {
    return "image/png"
  }

  // JPEG: the start-of-image marker followed by any segment marker.
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) {
    return "image/jpeg"
  }

  // WebP: a RIFF container whose form type is WEBP.
  if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WEBP") {
    return "image/webp"
  }

  // AVIF: an ISO base media file whose major brand is avif (or avis, a sequence).
  if (ascii(bytes, 4, 4) === "ftyp") {
    const brand = ascii(bytes, 8, 4)

    if (brand === "avif" || brand === "avis") {
      return "image/avif"
    }
  }

  return null
}

/**
 * True only when the bytes are exactly the image type the request declared.
 *
 * The sniffer only ever returns one of the four accepted types, so equality
 * also proves the declared type is an accepted one. This is the comparison
 * the upload endpoint makes before storing anything; it lives here so the
 * endpoint and its tests exercise the same code rather than two copies of
 * the rule.
 */
export function declaredImageTypeMatches(
  declared: string,
  bytes: Uint8Array
): boolean {
  const sniffed = sniffImageType(bytes)

  return sniffed !== null && sniffed === declared
}
