import Link from "next/link"
import { notFound } from "next/navigation"

import { SuspensionControl } from "@/components/admin/suspension-control"
import { Badge } from "@/components/ui/badge"
import { getStoreDetail } from "@/lib/admin/queries"
import { formatDate, formatNumber } from "@/lib/format"
import { PLATFORM_DOMAIN } from "@/lib/stores/schema"
import { cn } from "@/lib/utils"

/**
 * One store: how it is addressed, whether it is live, and what has been done to it.
 *
 * Suspending here closes the storefront without touching the workspace, which is
 * the narrower tool an operator wants for a single bad listing. The publication
 * state is shown first because "is it actually live" is the question that
 * decides whether suspension does anything.
 */
const Page = async ({ params }: { params: Promise<{ storeId: string }> }) => {
  const { storeId } = await params

  const detail = await getStoreDetail(storeId)

  if (!detail) {
    notFound()
  }

  const { store, workspace, page, publication, domains, audit } = detail
  const host = `${store.subdomain}.${PLATFORM_DOMAIN}`
  const live = store.status === "PUBLISHED"

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <Link
            href="/admin/stores"
            className="text-xs text-white/40 transition-colors hover:text-white"
          >
            ← All stores
          </Link>

          <h1 className="mt-2 font-heading text-2xl font-semibold tracking-tight">
            {store.name}
          </h1>
          <p className="mt-1 font-mono text-xs text-white/40">
            {host} · created {formatDate(store.createdAt)}
          </p>
        </div>

        <div className="flex items-center gap-2">
          {workspace && (
            <Link href={`/admin/workspaces/${workspace.id}`}>
              <Badge className="border-[#FF5C00]/40 bg-[#FF5C00]/10 text-[#FF5C00]">
                {workspace.name}
              </Badge>
            </Link>
          )}
          <Badge
            variant="outline"
            className={cn(
              "border-white/15",
              live
                ? "text-emerald-400"
                : store.status === "SUSPENDED"
                  ? "text-amber-300"
                  : "text-white/60"
            )}
          >
            {store.status}
          </Badge>
        </div>
      </div>

      {live && (
        <a
          href={`https://${host}`}
          target="_blank"
          rel="noreferrer noopener"
          className="w-fit text-sm font-medium text-[#FF5C00] transition-opacity hover:opacity-80"
        >
          Visit the storefront ↗
        </a>
      )}

      <SuspensionControl
        kind="store"
        id={store.id}
        workspaceId={store.workspaceId}
        isSuspended={store.status === "SUSPENDED"}
        suspendedReason={null}
        note="Suspending closes this storefront only. The workspace and the merchant's dashboard stay as they are."
      />

      <section className="flex flex-col gap-3">
        <h2 className="text-sm font-medium tracking-wide text-white/40 uppercase">
          Publication
        </h2>

        {publication && publication.retiredAt === null ? (
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-xl border border-white/10 bg-[#121212] px-4 py-3 text-sm text-white/70">
            <span className="text-emerald-400">Live</span>
            <span className="text-white/40">
              sequence {formatNumber(publication.sequence)} ·{" "}
              {publication.kind.toLowerCase()} ·{" "}
              {formatDate(publication.publishedAt)}
            </span>
          </div>
        ) : publication ? (
          <div className="rounded-xl border border-white/10 bg-[#121212] px-4 py-3 text-sm text-white/60">
            The current publication was retired{" "}
            {formatDate(publication.retiredAt)}.
          </div>
        ) : page ? (
          <p className="text-xs text-white/40">
            The page has never been published.
          </p>
        ) : (
          <p className="text-xs text-white/40">
            This store has no page record.
          </p>
        )}
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-sm font-medium tracking-wide text-white/40 uppercase">
          Store settings
        </h2>

        <dl className="grid gap-x-6 gap-y-3 rounded-xl border border-white/10 bg-[#121212] p-4 text-sm sm:grid-cols-3">
          {[
            { label: "Currency", value: store.currency },
            { label: "Locale", value: store.locale },
            { label: "Timezone", value: store.timezone },
          ].map((fact) => (
            <div key={fact.label}>
              <dt className="text-xs text-white/40">{fact.label}</dt>
              <dd className="mt-0.5 font-mono text-white/80">{fact.value}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-sm font-medium tracking-wide text-white/40 uppercase">
          Domains
        </h2>

        {domains.length === 0 ? (
          <p className="text-xs text-white/40">
            No domain record. The platform subdomain is derived from the store
            subdomain.
          </p>
        ) : (
          <ul className="flex flex-col divide-y divide-white/[0.06] rounded-xl border border-white/10 bg-[#121212]">
            {domains.map((domain) => (
              <li
                key={domain.id}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
              >
                <div className="min-w-0">
                  <p className="truncate font-mono text-xs text-white/80">
                    {domain.hostname}
                  </p>
                  <p className="mt-0.5 text-xs text-white/40">
                    {domain.type}
                    {domain.isCanonical && " · canonical"}
                    {domain.verifiedAt && ` · verified ${formatDate(domain.verifiedAt)}`}
                  </p>
                  {domain.lastError && (
                    <p className="mt-0.5 text-xs text-red-300/80">
                      {domain.lastError}
                    </p>
                  )}
                </div>

                <Badge
                  variant="outline"
                  className={cn(
                    "shrink-0 border-white/15",
                    domain.status === "ACTIVE"
                      ? "text-emerald-400"
                      : domain.status === "FAILED"
                        ? "text-red-300"
                        : "text-amber-300"
                  )}
                >
                  {domain.status}
                </Badge>
              </li>
            ))}
          </ul>
        )}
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
            Nothing has been done to this store through the panel.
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
