import { NextResponse, type NextRequest } from "next/server"

import {
  codSettingsFromStoreSettingsRow,
  toStorefrontCheckoutOptions,
  type CodSettingsRow,
} from "@/lib/commerce/cod"
import { queryOne } from "@/lib/db/query"
import { withServiceTransaction } from "@/lib/db/tenant"
import { normalizeHost } from "@/lib/storefront/host"
import { resolveStorefront } from "@/lib/storefront/resolve"

/**
 * Delivery and cash-on-delivery options for the storefront the request is on.
 *
 * Resolved from the Host header the same way the checkout route identifies its
 * store. The response holds only shopper-facing numbers and the merchant's
 * bKash/Nagad numbers — never credentials.
 */
export async function GET(request: NextRequest) {
  const host = normalizeHost(request.headers.get("host") ?? "")
  const resolved = await resolveStorefront(host)

  if (!resolved) {
    return NextResponse.json(
      { code: "STORE_NOT_AVAILABLE", message: "This store is not available." },
      { status: 404 }
    )
  }

  const row = await withServiceTransaction(
    (client) =>
      queryOne<CodSettingsRow>(
        client,
        `select cod_enabled,
                delivery_inside_dhaka_minor,
                delivery_outside_dhaka_minor,
                free_delivery_threshold_minor,
                cod_advance_type,
                cod_advance_fixed_minor,
                cod_advance_percent,
                cod_bkash_number,
                cod_nagad_number
         from public.store_settings
         where store_id = $1 and workspace_id = $2`,
        [resolved.storeId, resolved.workspaceId]
      ),
    { workspaceId: resolved.workspaceId }
  ).catch(() => null)

  return NextResponse.json(toStorefrontCheckoutOptions(codSettingsFromStoreSettingsRow(row)), {
    headers: {
      // Per-store and allowed to be stale briefly; settings changes are rare and
      // the order route recomputes everything server-side regardless.
      "Cache-Control": "public, s-maxage=30, stale-while-revalidate=120",
      Vary: "Host",
    },
  })
}
