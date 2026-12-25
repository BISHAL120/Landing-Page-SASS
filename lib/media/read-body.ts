/**
 * Reads a request body with a ceiling.
 *
 * The declared `Content-Length` is a claim, and a chunked body does not carry one
 * at all, so a route that buffered first and checked afterwards would let a client
 * make the Worker allocate an arbitrarily large body before refusing it. This
 * stops accumulating the moment the running total passes the limit, which is what
 * makes the ceiling a ceiling rather than a message.
 *
 * The remainder of an oversized body is deliberately not read: reading it is the
 * buffering this exists to prevent, and the runtime discards an unread request
 * body. Cancelling the reader instead resets the connection, which costs the
 * caller the explanation it is being sent.
 */
export type BoundedBody =
  | { ok: true; bytes: Uint8Array }
  | { ok: false; reason: "empty" | "too_large" | "unreadable" }

export async function readBoundedBody(
  body: ReadableStream<Uint8Array> | null,
  maxBytes: number
): Promise<BoundedBody> {
  // A ceiling that is not a finite, non-negative number is not a ceiling:
  // `total > NaN` and `total > Infinity` are never true, so either would
  // buffer the whole body. Refuse before reading a byte instead.
  if (!Number.isFinite(maxBytes) || maxBytes < 0) {
    return { ok: false, reason: "too_large" }
  }

  if (!body) {
    return { ok: false, reason: "empty" }
  }

  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0

  try {
    while (true) {
      const { done, value } = await reader.read()

      if (done) {
        break
      }

      total += value.byteLength

      if (total > maxBytes) {
        return { ok: false, reason: "too_large" }
      }

      chunks.push(value)
    }
  } catch (error) {
    // A body that dies mid-flight is not a body: reported separately so the
    // caller can answer with a fault rather than with "that file is empty".
    console.error("[media] could not read the upload body:", error)

    return { ok: false, reason: "unreadable" }
  }

  if (total === 0) {
    return { ok: false, reason: "empty" }
  }

  const bytes = new Uint8Array(total)
  let offset = 0

  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }

  return { ok: true, bytes }
}
