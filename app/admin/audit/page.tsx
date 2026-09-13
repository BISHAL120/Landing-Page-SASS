import { AdminPager } from "@/components/admin/admin-pager"
import { Button } from "@/components/ui/button"
import { listAuditLog } from "@/lib/admin/queries"
import { formatDate } from "@/lib/format"

/**
 * What operators have done.
 *
 * The table is append-only by trigger, so this is a record rather than a view
 * that somebody could have edited. It is the reason every operator action
 * demands a reason string: a log of actions without reasons answers "who" and
 * not "why".
 *
 * The filter is a prefix match, so `marketplace.` selects everything the
 * marketplace administration did.
 */
const Page = async ({
  searchParams,
}: {
  searchParams: Promise<{ action?: string; offset?: string }>
}) => {
  const { action, offset } = await searchParams
  const prefix = action?.trim() ?? ""
  const pageOffset = Math.max(0, Number(offset) || 0)

  const { entries, total } = await listAuditLog({
    action: prefix,
    offset: pageOffset,
  })

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-heading text-2xl font-semibold tracking-tight">
            Audit log
          </h1>
          <p className="mt-1 text-sm text-white/50">
            Every privileged action, newest first. Append-only.
          </p>
        </div>

        <form action="/admin/audit" method="get" className="flex items-end gap-2">
          <div className="flex flex-col gap-1">
            <label className="text-xs text-white/40" htmlFor="action-filter">
              Action starts with
            </label>
            <input
              id="action-filter"
              name="action"
              defaultValue={prefix}
              placeholder="workspace."
              className="h-9 w-56 rounded-lg border border-white/10 bg-white/[0.02] px-2.5 text-sm text-white placeholder:text-white/30 focus:border-[#FF5C00]/50 focus:outline-none"
            />
          </div>

          <Button
            type="submit"
            className="h-9 rounded-lg bg-[#FF5C00] px-4 text-sm font-semibold text-white hover:bg-[#FF6A1A]"
          >
            Filter
          </Button>
        </form>
      </div>

      {entries.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-white/15 px-6 py-16 text-center">
          <h2 className="text-lg font-semibold tracking-tight text-white">
            Nothing recorded
          </h2>
          <p className="max-w-md text-sm text-white/50">
            {prefix
              ? `No action starts with "${prefix}".`
              : "No operator action has been taken yet."}
          </p>
        </div>
      ) : (
        <ul className="flex flex-col divide-y divide-white/[0.06] rounded-xl border border-white/10 bg-[#121212]">
          {entries.map((entry) => (
            <li key={entry.id} className="px-4 py-3.5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="font-mono text-xs text-white/80">{entry.action}</p>
                <p className="text-xs text-white/40">
                  {formatDate(entry.createdAt)}
                </p>
              </div>

              <p className="mt-1 text-xs text-white/45">
                {entry.actorEmail ?? "unknown operator"}
                {entry.targetType && (
                  <>
                    {" · "}
                    {entry.targetType}
                    {entry.targetId && (
                      <span className="font-mono"> {entry.targetId}</span>
                    )}
                  </>
                )}
              </p>

              {Object.keys(entry.details).length > 0 && (
                <p className="mt-1 font-mono text-xs break-all text-white/35">
                  {JSON.stringify(entry.details)}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}

      <AdminPager
        base="/admin/audit"
        params={{ action: prefix || undefined }}
        offset={pageOffset}
        total={total}
      />
    </div>
  )
}

export default Page
