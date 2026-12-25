/**
 * Which public tables are tenant business data, and the FK-safe copy order for
 * moving one workspace's rows between the shared database and its isolated
 * tenant database.
 *
 * Control-plane tables stay in the shared Neon database ALWAYS and are never
 * copied into a tenant database: auth (auth_*), profiles/permissions,
 * workspaces/memberships/invitations, billing/subscriptions/invoices/payments,
 * plans/entitlements/usage, tenant registry/provisioning/outbox, admin/audit/
 * alerts, marketplace catalogue/purchases/library, section installations and
 * platform reporting. The tenant database schema deliberately does not
 * duplicate them as a source of truth.
 *
 * Every business table carries workspace_id, so the copy is always scoped by
 * `where workspace_id = $1`. `pk` is the deterministic primary-key tuple used
 * for stable pagination, conflict targets and checksums.
 */

export type BusinessTable = {
  name: string
  pk: readonly string[]
  /**
   * Append-only tables whose rows are never updated in place. Copy uses
   * `on conflict do nothing` so a retry cannot trip an immutability trigger in
   * the shared database on the reverse path.
   */
  immutable?: boolean
}

/** Parents before children. */
export const BUSINESS_TABLES: readonly BusinessTable[] = [
  { name: "stores", pk: ["id"] },
  { name: "store_settings", pk: ["store_id"] },
  { name: "pages", pk: ["id"] },
  { name: "page_drafts", pk: ["id"] },
  { name: "page_revisions", pk: ["id"], immutable: true },
  { name: "publications", pk: ["id"] },
  { name: "products", pk: ["id"] },
  { name: "product_variants", pk: ["id"] },
  { name: "product_addons", pk: ["id"] },
  { name: "product_images", pk: ["id"] },
  { name: "customers", pk: ["id"] },
  { name: "orders", pk: ["id"] },
  { name: "order_items", pk: ["id"] },
  { name: "payment_attempts", pk: ["id"] },
  { name: "order_refunds", pk: ["id"] },
  { name: "order_status_history", pk: ["id"], immutable: true },
  { name: "store_courier_integrations", pk: ["id"] },
  { name: "courier_consignments", pk: ["id"] },
  { name: "courier_webhook_events", pk: ["id"] },
  { name: "courier_audit_events", pk: ["id"], immutable: true },
  { name: "domains", pk: ["id"] },
  { name: "domain_operations", pk: ["id"] },
  { name: "store_conversion_integrations", pk: ["id"] },
  { name: "conversion_events", pk: ["id"] },
  { name: "conversion_deliveries", pk: ["id"] },
  { name: "storefront_events", pk: ["id"] },
  { name: "report_store_daily", pk: ["store_id", "day"] },
  { name: "report_workspace_daily", pk: ["workspace_id", "day"] },
]

export const BUSINESS_TABLE_NAMES: readonly string[] = BUSINESS_TABLES.map(
  (table) => table.name
)

export const CONTROL_PLANE_TABLES: readonly string[] = [
  "auth_attempts",
  "auth_users",
  "auth_sessions",
  "auth_tokens",
  "auth_totp_factors",
  "auth_recovery_codes",
  "auth_login_attempts",
  "profiles",
  "platform_admins",
  "platform_alerts",
  "platform_audit_log",
  "workspaces",
  "workspace_memberships",
  "workspace_invitations",
  "workspace_library_items",
  "plans",
  "plan_versions",
  "plan_prices",
  "plan_entitlements",
  "feature_definitions",
  "entitlement_grants",
  "subscriptions",
  "subscription_invoices",
  "platform_payment_attempts",
  "platform_payment_events",
  "payment_events",
  "marketplace_items",
  "marketplace_variants",
  "marketplace_prices",
  "marketplace_purchases",
  "usage_counters",
  "usage_periods",
  "usage_reservations",
  "tenant_databases",
  "tenant_operations",
  "tenant_outbox_events",
  "provisioning_jobs",
  "report_checkpoints",
  "report_payment_provider_daily",
  "section_installations",
]

export function businessTable(name: string): BusinessTable {
  const found = BUSINESS_TABLES.find((table) => table.name === name)

  if (!found) {
    throw new Error(`Unknown business table: ${name}`)
  }

  return found
}

/** Parents-last order for removing a workspace's shared business copy. */
export function reverseBusinessTables(): readonly BusinessTable[] {
  return [...BUSINESS_TABLES].reverse()
}
