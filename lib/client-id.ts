/**
 * A random id from browser code.
 *
 * `crypto.randomUUID()` only exists in secure contexts. A storefront served
 * over plain HTTP (a custom domain before its certificate lands, a local or
 * LAN preview) has no `randomUUID`, and calling it there throws — which once
 * killed checkout submission silently, because the idempotency key was
 * generated before the try block that reports failures to the shopper.
 * `crypto.getRandomValues` is available in insecure contexts too, so the
 * fallback builds a UUID-shaped string from it; the last resort is
 * time+Math.random, still unique enough for an idempotency key or a local
 * list key, which is all these ids are.
 */
export function randomClientId(): string {
  try {
    if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
      return crypto.randomUUID()
    }
  } catch {
    // Fall through to the manual forms below.
  }

  try {
    const bytes = new Uint8Array(16)
    crypto.getRandomValues(bytes)
    bytes[6] = (bytes[6] & 0x0f) | 0x40
    bytes[8] = (bytes[8] & 0x3f) | 0x80
    const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("")
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
  } catch {
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}-${Math.random().toString(36).slice(2, 12)}`
  }
}
