/**
 * Permission catalogue and role mapping (requirement 10.3).
 *
 * Authorization is checked in server code, never only in the UI. Requirement
 * 10.3 is explicit about this, and the reason is practical: a hidden button is
 * not a control, it is a hint.
 */

export const PERMISSIONS = [
  "workspace.manage",
  "billing.manage",
  "store.create",
  "store.manage",
  "page.edit",
  "page.publish",
  "order.view",
  "order.manage",
  "customer.view",
  "analytics.view",
  "integration.manage",
  "domain.manage",
  "marketplace.purchase",
  "team.manage",
] as const

export type Permission = (typeof PERMISSIONS)[number]

export type WorkspaceRole = "OWNER" | "ADMIN" | "STAFF"

/**
 * How each role maps onto the catalogue.
 *
 * OWNER is the only role that can touch billing or the workspace itself, which
 * matches requirement 6.2 (the owner holds the subscription and team
 * membership). STAFF is deliberately narrow: orders, customers and analytics,
 * with no authority over money or configuration (requirement 6.4).
 */
const ROLE_PERMISSIONS: Record<WorkspaceRole, readonly Permission[]> = {
  OWNER: PERMISSIONS,
  ADMIN: [
    "store.create",
    "store.manage",
    "page.edit",
    "page.publish",
    "order.view",
    "order.manage",
    "customer.view",
    "analytics.view",
    "integration.manage",
    "domain.manage",
    "marketplace.purchase",
    "team.manage",
  ],
  STAFF: ["order.view", "customer.view", "analytics.view"],
}

export function hasPermission(
  role: WorkspaceRole,
  permission: Permission
): boolean {
  return ROLE_PERMISSIONS[role].includes(permission)
}

/**
 * Human-readable labels for the team screen.
 */
export const ROLE_LABELS: Record<WorkspaceRole, string> = {
  OWNER: "Owner",
  ADMIN: "Admin",
  STAFF: "Staff",
}

export function isWorkspaceRole(value: string): value is WorkspaceRole {
  return value === "OWNER" || value === "ADMIN" || value === "STAFF"
}
