import Link from "next/link"
import { notFound } from "next/navigation"

import { GrantEditor } from "@/components/admin/grant-editor"
import { SuspensionControl } from "@/components/admin/suspension-control"
import { Badge } from "@/components/ui/badge"
import { getWorkspaceDetail, listFeatures } from "@/lib/admin/queries"
import { formatDate, formatNumber } from "@/lib/format"
import { cn } from "@/lib/utils"

/**
 * One workspace: who is in it, what it holds, what it has been given, and what
 * has been done to it.
 *
 * The suspension control is deliberately first and blunt about what it does —
 * suspending a workspace takes its storefronts down as well, and an operator
 * should know that before pressing it.
 */
const Page = async ({
  params,
}: {
  params: Promise<{ workspaceId: string }>
}) => {
  const { workspaceId } = await params

  const [detail, features] = await Promise.all([
    getWorkspaceDetail(workspaceId),
    listFeatures(),
  ])

  if (!detail) {
    notFound()
  }

  const { workspace, plan, members, stores, grants, usage, audit } = detail

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <Link
            href="/admin/workspaces"
            className="text-xs text-white/40 transition-colors hover:text-white"
          >
            ← All workspaces
          </Link>

          <h1 className="mt-2 font-heading text-2xl font-semibold tracking-tight">
            {workspace.name}
          </h1>
          <p className="mt-1 font-mono text-xs text-white/40">
            {workspace.slug} · created {formatDate(workspace.createdAt)}
          </p>
        </div>

        <div className="flex items-center gap-2">
          {plan && (
            <Badge className="border-[#FF5C00]/40 bg-[#FF5C00]/10 text-[#FF5C00]">
              {plan.name}
            </Badge>
          )}
          <Badge
            variant="outline"
            className={cn(
              "border-white/15",
              workspace.status === "ACTIVE" ? "text-emerald-400" : "text-amber-300"
            )}
          >
            {workspace.status}
          </Badge>
        </div>
      </div>

      <SuspensionControl
        kind="workspace"
        id={workspace.id}
        isSuspended={workspace.status === "SUSPENDED"}
        suspendedReason={workspace.suspendedReason}
        note="Suspending takes the dashboard away from every member and closes the workspace's storefronts. Nothing is deleted, and reactivating restores both."
      />

      {plan && (
        <section className="flex flex-col gap-3">
          <h2 className="text-sm font-medium tracking-wide text-white/40 uppercase">
            Subscription
          </h2>
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-xl border border-white/10 bg-[#121212] px-4 py-3 text-sm text-white/70">
            <span>
              {plan.name} · {plan.status}
            </span>
            <span className="text-white/40">
              {plan.currentPeriodEnd
                ? `Renews or lapses ${formatDate(plan.currentPeriodEnd)}`
                : "No period end recorded"}
            </span>
            <span className="text-white/40">
              {formatNumber(usage.length)} metered{" "}
              {usage.length === 1 ? "resource" : "resources"} this period
            </span>
            <Link
              href={`/admin/subscriptions/${plan.id}`}
              className="text-[#FF5C00] transition-opacity hover:opacity-80"
            >
              Open billing
            </Link>
          </div>

          {usage.length > 0 && (
            <ul className="flex flex-wrap gap-2">
              {usage.map((entry) => (
                <li
                  key={entry.resourceKey}
                  className="rounded-lg border border-white/10 px-3 py-1.5 text-xs text-white/60"
                >
                  <span className="font-mono text-white/45">
                    {entry.resourceKey}
                  </span>{" "}
                  {formatNumber(entry.used + entry.reserved)}
                  {" / "}
                  {entry.hardLimit === null
                    ? "unlimited"
                    : formatNumber(entry.hardLimit)}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      <section className="flex flex-col gap-3">
        <h2 className="text-sm font-medium tracking-wide text-white/40 uppercase">
          Members
        </h2>

        <ul className="flex flex-col divide-y divide-white/[0.06] rounded-xl border border-white/10 bg-[#121212]">
          {members.map((member) => (
            <li
              key={member.userId}
              className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
            >
              <div className="min-w-0">
                <Link
                  href={`/admin/users/${member.userId}`}
                  className="truncate text-sm text-white/85 transition-colors hover:text-[#FF5C00]"
                >
                  {member.fullName ?? member.email}
                </Link>
                {member.fullName && (
                  <p className="truncate text-xs text-white/40">{member.email}</p>
                )}
              </div>

              <span className="shrink-0 text-xs font-medium text-white/50">
                {member.role} · {member.status}
              </span>
            </li>
          ))}
        </ul>
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-sm font-medium tracking-wide text-white/40 uppercase">
          Stores
        </h2>

        {stores.length === 0 ? (
          <p className="text-xs text-white/40">
            This workspace has no stores yet.
          </p>
        ) : (
          <ul className="flex flex-col gap-3">
            {stores.map((store) => (
              <li key={store.id} className="flex flex-col gap-3">
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 bg-[#121212] px-4 py-3">
                  <div className="min-w-0">
                    <Link
                      href={`/admin/stores/${store.id}`}
                      className="block truncate text-sm text-white/85 transition-colors hover:text-[#FF5C00]"
                    >
                      {store.name}
                    </Link>
                    <p className="mt-0.5 font-mono text-xs text-white/40">
                      {store.subdomain} · created {formatDate(store.createdAt)}
                    </p>
                  </div>

                  <Badge
                    variant="outline"
                    className={cn(
                      "border-white/15",
                      store.status === "PUBLISHED"
                        ? "text-emerald-400"
                        : store.status === "SUSPENDED"
                          ? "text-amber-300"
                          : "text-white/60"
                    )}
                  >
                    {store.status}
                  </Badge>
                </div>

                <SuspensionControl
                  kind="store"
                  id={store.id}
                  workspaceId={workspace.id}
                  isSuspended={store.status === "SUSPENDED"}
                  suspendedReason={null}
                  note="Suspending closes this storefront only. The merchant can still work on the page."
                />
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-sm font-medium tracking-wide text-white/40 uppercase">
          Entitlement grants
        </h2>

        <GrantEditor
          workspaceId={workspace.id}
          features={features.map((feature) => ({
            key: feature.key,
            name: feature.name,
            valueType: feature.valueType,
          }))}
          grants={grants}
        />
      </section>

      <section className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-4">
          <h2 className="text-sm font-medium tracking-wide text-white/40 uppercase">
            Recent operator activity
          </h2>

          <Link
            href="/admin/audit"
            className="text-xs font-medium text-[#FF5C00] transition-opacity hover:opacity-80"
          >
            Full audit log
          </Link>
        </div>

        {audit.length === 0 ? (
          <p className="text-xs text-white/40">
            Nothing has been done to this workspace through the panel.
          </p>
        ) : (
          <ul className="flex flex-col divide-y divide-white/[0.06] rounded-xl border border-white/10 bg-[#121212]">
            {audit.map((entry) => (
              <li key={entry.id} className="px-4 py-3">
                <p className="font-mono text-xs text-white/70">{entry.action}</p>
                <p className="mt-0.5 text-xs text-white/40">
                  {entry.actorEmail ?? "unknown operator"} ·{" "}
                  {formatDate(entry.createdAt)}
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}

export default Page
