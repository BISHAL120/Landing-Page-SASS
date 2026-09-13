import Link from "next/link"
import { notFound } from "next/navigation"

import { SuspensionControl } from "@/components/admin/suspension-control"
import { Badge } from "@/components/ui/badge"
import { getProfileDetail } from "@/lib/admin/queries"
import { formatDate } from "@/lib/format"
import { cn } from "@/lib/utils"

/**
 * One account: where it is a member, whether it runs the platform, and what has
 * been done to it.
 *
 * Suspending an operator is called out in the note, because the panel will close
 * on them the moment they do it.
 */
const Page = async ({ params }: { params: Promise<{ userId: string }> }) => {
  const { userId } = await params

  const detail = await getProfileDetail(userId)

  if (!detail) {
    notFound()
  }

  const { profile, memberships, isPlatformAdmin, audit } = detail

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <Link
            href="/admin/users"
            className="text-xs text-white/40 transition-colors hover:text-white"
          >
            ← All accounts
          </Link>

          <h1 className="mt-2 font-heading text-2xl font-semibold tracking-tight">
            {profile.fullName ?? profile.email}
          </h1>
          <p className="mt-1 font-mono text-xs text-white/40">
            {profile.email} · joined {formatDate(profile.createdAt)}
          </p>
        </div>

        <div className="flex items-center gap-2">
          {isPlatformAdmin && (
            <Badge className="border-[#FF5C00]/40 bg-[#FF5C00]/10 text-[#FF5C00]">
              Platform operator
            </Badge>
          )}
          <Badge
            variant="outline"
            className={cn(
              "border-white/15",
              profile.status === "ACTIVE" ? "text-emerald-400" : "text-amber-300"
            )}
          >
            {profile.status}
          </Badge>
        </div>
      </div>

      <SuspensionControl
        kind="account"
        id={profile.id}
        isSuspended={profile.status === "SUSPENDED"}
        suspendedReason={profile.suspendedReason}
        note={
          isPlatformAdmin
            ? "This account is a platform operator: suspending it closes the operator panel for them on their next request, and only another operator can undo it."
            : "Suspending takes every workspace away from this account. Nothing is deleted, and reactivating restores their memberships."
        }
      />

      <section className="flex flex-col gap-3">
        <h2 className="text-sm font-medium tracking-wide text-white/40 uppercase">
          Memberships
        </h2>

        {memberships.length === 0 ? (
          <p className="text-xs text-white/40">
            This account belongs to no workspace.
          </p>
        ) : (
          <ul className="flex flex-col divide-y divide-white/[0.06] rounded-xl border border-white/10 bg-[#121212]">
            {memberships.map((membership) => (
              <li
                key={membership.workspaceId}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
              >
                <Link
                  href={`/admin/workspaces/${membership.workspaceId}`}
                  className="truncate text-sm text-white/85 transition-colors hover:text-[#FF5C00]"
                >
                  {membership.workspaceName}
                </Link>

                <span className="shrink-0 text-xs font-medium text-white/50">
                  {membership.role} · {membership.status}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-sm font-medium tracking-wide text-white/40 uppercase">
          Recent operator activity
        </h2>

        {audit.length === 0 ? (
          <p className="text-xs text-white/40">
            Nothing has been done to this account through the panel.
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
