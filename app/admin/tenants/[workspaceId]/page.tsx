import Link from "next/link"
import { notFound } from "next/navigation"

import { TenantControls } from "@/components/admin/tenant-controls"
import { Badge } from "@/components/ui/badge"
import { getTenantDetail } from "@/lib/admin/queries"
import { formatDate, formatNumber } from "@/lib/format"
import { cn } from "@/lib/utils"

/**
 * One tenant's storage and migration state.
 *
 * The operation ledger is the point: it shows what was asked for, how far it got
 * and why it stopped, which is what a retry decision needs. Nothing here reveals
 * a connection string or runtime role — requirement 19.5 keeps tenant
 * credentials out of the browser.
 */
const Page = async ({
  params,
}: {
  params: Promise<{ workspaceId: string }>
}) => {
  const { workspaceId } = await params

  const detail = await getTenantDetail(workspaceId)

  if (!detail) {
    notFound()
  }

  const { tenant, operations, provisioningJobs } = detail
  const failed = operations
    .filter((operation) => operation.state === "FAILED")
    .map((operation) => ({
      id: operation.id,
      kind: operation.kind,
      errorDetail: operation.errorDetail,
    }))

  const open = operations
    .filter((operation) =>
      ["REQUESTED", "PROVISIONING", "MIGRATING"].includes(operation.state)
    )
    .map((operation) => ({ id: operation.id, kind: operation.kind }))

  const facts = [
    { label: "Storage mode", value: tenant.storageMode },
    { label: "Status", value: tenant.status },
    { label: "Legacy provisioning", value: tenant.provisioningStatus },
    { label: "Schema version", value: `v${tenant.schemaVersion}` },
    { label: "Region", value: tenant.region ?? "—" },
    { label: "Provisioned", value: formatDate(tenant.provisionedAt) },
    { label: "Retained until", value: formatDate(tenant.retainedUntil) },
    { label: "Last migrated", value: formatDate(tenant.lastMigratedAt) },
    { label: "Last verified", value: formatDate(tenant.lastVerifiedAt) },
    { label: "Last health check", value: formatDate(tenant.lastHealthAt) },
  ]

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <Link
            href="/admin/tenants"
            className="text-xs text-white/40 transition-colors hover:text-white"
          >
            ← All tenants
          </Link>

          <h1 className="mt-2 font-heading text-2xl font-semibold tracking-tight">
            {tenant.workspaceName}
          </h1>
          <p className="mt-1 font-mono text-xs text-white/40">
            {tenant.workspaceSlug}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Link href={`/admin/workspaces/${tenant.workspaceId}`}>
            <Badge className="border-[#FF5C00]/40 bg-[#FF5C00]/10 text-[#FF5C00]">
              Open workspace
            </Badge>
          </Link>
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
      </div>

      <dl className="grid gap-x-6 gap-y-3 rounded-xl border border-white/10 bg-[#121212] p-4 text-sm sm:grid-cols-4">
        {facts.map((fact) => (
          <div key={fact.label}>
            <dt className="text-xs text-white/40">{fact.label}</dt>
            <dd className="mt-0.5 font-mono text-white/80">{fact.value}</dd>
          </div>
        ))}
      </dl>

      <TenantControls
        workspaceId={tenant.workspaceId}
        storageMode={tenant.storageMode}
        failedOperations={failed}
        openOperations={open}
        provisioningJobs={provisioningJobs}
      />

      <section className="flex flex-col gap-3">
        <h2 className="text-sm font-medium tracking-wide text-white/40 uppercase">
          Operations
        </h2>

        {operations.length === 0 ? (
          <p className="text-xs text-white/40">
            Nothing has been requested for this tenant.
          </p>
        ) : (
          <ul className="flex flex-col divide-y divide-white/[0.06] rounded-xl border border-white/10 bg-[#121212]">
            {operations.map((operation) => (
              <li
                key={operation.id}
                className="flex flex-wrap items-start justify-between gap-3 px-4 py-3.5"
              >
                <div className="min-w-0">
                  <p className="font-mono text-xs text-white/80">
                    {operation.kind}
                    {operation.targetMode && ` → ${operation.targetMode}`}
                    {operation.targetSchemaVersion !== null &&
                      ` → v${operation.targetSchemaVersion}`}
                  </p>
                  <p className="mt-0.5 text-xs text-white/40">
                    {operation.reason} ·{" "}
                    {operation.requestedBy ?? "unknown operator"} ·{" "}
                    {formatDate(operation.requestedAt)}
                    {operation.attempts > 0 &&
                      ` · ${formatNumber(operation.attempts)} ${
                        operation.attempts === 1 ? "attempt" : "attempts"
                      }`}
                  </p>
                  {operation.step && (
                    <p className="mt-0.5 text-xs text-white/35">
                      at: {operation.step}
                    </p>
                  )}
                  {operation.errorDetail && (
                    <p className="mt-0.5 text-xs text-red-300/80">
                      {operation.errorCode ? `${operation.errorCode}: ` : ""}
                      {operation.errorDetail}
                    </p>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-3">
                  {/* Only a worker advances progress; a REQUESTED row showing
                      "0%" would read as "running and stuck". */}
                  {(operation.state === "PROVISIONING" ||
                    operation.state === "MIGRATING") && (
                    <span className="text-xs text-white/35">
                      {operation.progress}%
                    </span>
                  )}
                  <Badge
                    variant="outline"
                    className={cn(
                      "border-white/15",
                      operation.state === "READY"
                        ? "text-emerald-400"
                        : operation.state === "FAILED"
                          ? "text-red-300"
                          : "text-amber-300"
                    )}
                  >
                    {operation.state}
                  </Badge>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}

export default Page
