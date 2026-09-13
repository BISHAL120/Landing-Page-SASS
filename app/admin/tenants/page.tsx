import Link from "next/link"

import { AdminPager } from "@/components/admin/admin-pager"
import { Badge } from "@/components/ui/badge"
import { ADMIN_STORAGE_MODES, listTenants } from "@/lib/admin/queries"
import { formatDate, formatNumber } from "@/lib/format"
import { cn } from "@/lib/utils"

/**
 * The tenant registry.
 *
 * Where each workspace's data actually lives and what state it is in. Failures
 * lead: the useful row is the one a migration stopped on, not the healthy one.
 */
const Page = async ({
  searchParams,
}: {
  searchParams: Promise<{ mode?: string; offset?: string }>
}) => {
  const { mode, offset } = await searchParams
  const active = (ADMIN_STORAGE_MODES as readonly string[]).includes(mode ?? "")
    ? (mode ?? "")
    : ""
  const pageOffset = Math.max(0, Number(offset) || 0)

  const { tenants, total } = await listTenants({ mode: active, offset: pageOffset })

  const modeHref = (value: string) =>
    value ? `/admin/tenants?mode=${value}` : "/admin/tenants"

  return (
    <div className="flex flex-col gap-8">
      <div>
        <h1 className="font-heading text-2xl font-semibold tracking-tight">
          Tenants
        </h1>
        <p className="mt-1 text-sm text-white/50">
          {total === 0
            ? "Nothing matches."
            : `${formatNumber(total)} ${total === 1 ? "tenant" : "tenants"} · storage mode, schema version and provisioning state.`}
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {["", ...ADMIN_STORAGE_MODES].map((value) => (
          <Link
            key={value || "all"}
            href={modeHref(value)}
            aria-current={active === value ? "true" : undefined}
            className={cn(
              "rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors",
              active === value
                ? "border-[#FF5C00]/40 bg-[#FF5C00]/10 text-[#FF5C00]"
                : "border-white/10 text-white/50 hover:bg-white/5 hover:text-white"
            )}
          >
            {value || "All"}
          </Link>
        ))}
      </div>

      {tenants.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-white/15 px-6 py-16 text-center">
          <h2 className="text-lg font-semibold tracking-tight text-white">
            No tenants
          </h2>
          <p className="max-w-md text-sm text-white/50">
            {active
              ? "No workspace is on that storage mode."
              : "No workspace has a tenant registry row yet."}
          </p>
        </div>
      ) : (
        <ul className="flex flex-col divide-y divide-white/[0.06] rounded-xl border border-white/10 bg-[#121212]">
          {tenants.map((tenant) => (
            <li key={tenant.workspaceId}>
              <Link
                href={`/admin/tenants/${tenant.workspaceId}`}
                className="flex flex-wrap items-center justify-between gap-4 px-4 py-3.5 transition-colors hover:bg-white/[0.03]"
              >
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-white">
                    {tenant.workspaceName}
                  </p>
                  <p className="mt-0.5 font-mono text-xs text-white/40">
                    {tenant.workspaceSlug} · schema v{tenant.schemaVersion}
                    {tenant.region && ` · ${tenant.region}`}
                    {tenant.lastHealthAt &&
                      ` · checked ${formatDate(tenant.lastHealthAt)}`}
                  </p>
                  {tenant.lastError && (
                    <p className="mt-1 max-w-xl text-xs text-red-300/80">
                      {tenant.lastError}
                    </p>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  {tenant.openOperations > 0 && (
                    <Badge
                      variant="outline"
                      className="border-[#FF5C00]/40 text-[#FF5C00]"
                    >
                      {tenant.openOperations} open
                    </Badge>
                  )}
                  <Badge
                    variant="outline"
                    className="border-white/15 text-white/60"
                  >
                    {tenant.storageMode}
                  </Badge>
                  <Badge
                    variant="outline"
                    className={cn(
                      "border-white/15",
                      tenant.provisioningStatus === "READY"
                        ? "text-emerald-400"
                        : tenant.provisioningStatus === "FAILED"
                          ? "text-red-300"
                          : "text-amber-300"
                    )}
                  >
                    {tenant.provisioningStatus}
                  </Badge>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}

      <AdminPager
        base="/admin/tenants"
        params={{ mode: active || undefined }}
        offset={pageOffset}
        total={total}
      />
    </div>
  )
}

export default Page
