import {
  PERMISSIONS,
  hasPermission,
  isWorkspaceRole,
  type Permission,
  type WorkspaceRole,
} from "../permissions"

export { PERMISSIONS, type Permission, type WorkspaceRole }

/**
 * Role-based authorization over the existing permission catalogue.
 *
 * The vocabulary is intentionally reused from lib/permissions.ts rather than
 * redefined here: tenant roles (OWNER/ADMIN/STAFF) and their permissions already
 * exist, and a second copy would drift.
 *
 * Platform admin is a separate axis. Being a platform operator is not a
 * workspace membership and must not silently grant access to tenant data:
 * `canTenant` and `requireTenantPermission` only consult workspace roles and
 * ignore the platform-admin flag. Operator surfaces check platform admin
 * explicitly.
 */

export class PermissionDeniedError extends Error {
  readonly code = "PERMISSION_DENIED" as const
  readonly permission: Permission

  constructor(permission: Permission) {
    super(`Missing permission: ${permission}`)
    this.name = "PermissionDeniedError"
    this.permission = permission
  }
}

export class PlatformAdminRequiredError extends Error {
  readonly code = "PLATFORM_ADMIN_REQUIRED" as const

  constructor() {
    super("Platform administrator access is required.")
    this.name = "PlatformAdminRequiredError"
  }
}

export type WorkspacePrincipal = {
  userId?: string
  roles: readonly WorkspaceRole[]
  isPlatformAdmin?: boolean
}

/**
 * True when any supplied workspace role grants the permission. Unknown roles
 * fail closed rather than indexing an undefined map.
 */
export function can(
  roles: readonly WorkspaceRole[],
  permission: Permission
): boolean {
  if (!Array.isArray(roles)) {
    return false
  }

  return roles.some(
    (role) => isWorkspaceRole(role) && hasPermission(role, permission)
  )
}

/**
 * Tenant permission check that deliberately ignores platform admin. A platform
 * administrator still needs an active workspace role to touch tenant data.
 */
export function canTenant(
  principal: WorkspacePrincipal,
  permission: Permission
): boolean {
  return can(principal.roles, permission)
}

export function requirePermission(
  roles: readonly WorkspaceRole[],
  permission: Permission
): void {
  if (!can(roles, permission)) {
    throw new PermissionDeniedError(permission)
  }
}

export function requireTenantPermission(
  principal: WorkspacePrincipal,
  permission: Permission
): void {
  if (!canTenant(principal, permission)) {
    throw new PermissionDeniedError(permission)
  }
}

export function isPlatformAdmin(principal: {
  isPlatformAdmin?: boolean
}): boolean {
  return principal.isPlatformAdmin === true
}

export function requirePlatformAdmin(principal: {
  isPlatformAdmin?: boolean
}): void {
  if (!isPlatformAdmin(principal)) {
    throw new PlatformAdminRequiredError()
  }
}
