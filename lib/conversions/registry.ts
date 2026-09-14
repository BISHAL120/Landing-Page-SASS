import { metaConversionProvider } from "./meta"
import type { ConversionProvider } from "./types"

/**
 * The conversion providers this deployment can deliver through.
 *
 * A registry rather than a direct import in the worker, for the same reason the
 * payment adapters have one: the delivery loop resolves a provider by the key
 * stored on the delivery row, so adding a second is a new entry here and a new
 * `conversion_provider` value, not a branch in the queue.
 */
const PROVIDERS: ConversionProvider[] = [metaConversionProvider]

export function getConversionProvider(key: string): ConversionProvider | null {
  return PROVIDERS.find((provider) => provider.key === key) ?? null
}
