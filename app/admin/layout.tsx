import Link from "next/link"

import { requirePlatformAdmin } from "@/lib/admin/guard"

/**
 * The operator area.
 *
 * Deliberately not the dashboard shell: it belongs to nobody's workspace, and
 * reusing that chrome would put a workspace name above a page that ignores
 * workspaces entirely.
 */
const AdminLayout = async ({ children }: { children: React.ReactNode }) => {
  await requirePlatformAdmin()

  return (
    <div className="min-h-svh bg-[#0a0a0a] text-white">
      <header className="sticky top-0 z-40 h-[var(--dashboard-header)] border-b border-white/10 bg-[#0a0a0a]/90 backdrop-blur">
        <div className="mx-auto flex h-full max-w-[1400px] items-center justify-between px-5 lg:px-8">
          <div className="flex items-center gap-6">
            <Link
              href="/admin"
              className="font-heading text-sm font-semibold tracking-tight"
            >
              Bikry <span className="text-white/40">operator</span>
            </Link>

            <nav className="flex items-center gap-4 text-sm">
              <Link
                href="/admin"
                className="text-white/60 transition-colors hover:text-white"
              >
                Overview
              </Link>
              <Link
                href="/admin/workspaces"
                className="text-white/60 transition-colors hover:text-white"
              >
                Workspaces
              </Link>
              <Link
                href="/admin/users"
                className="text-white/60 transition-colors hover:text-white"
              >
                Accounts
              </Link>
              <Link
                href="/admin/jobs"
                className="text-white/60 transition-colors hover:text-white"
              >
                Jobs
              </Link>
              <Link
                href="/admin/audit"
                className="text-white/60 transition-colors hover:text-white"
              >
                Audit
              </Link>
              <Link
                href="/admin/plans"
                className="text-white/60 transition-colors hover:text-white"
              >
                Plans
              </Link>
              <Link
                href="/admin/marketplace"
                className="text-white/60 transition-colors hover:text-white"
              >
                Marketplace
              </Link>
            </nav>
          </div>

          <Link
            href="/dashboard"
            className="text-xs text-white/40 transition-colors hover:text-white"
          >
            Back to the app
          </Link>
        </div>
      </header>

      <main className="mx-auto flex max-w-[1400px] flex-col gap-8 px-5 py-8 lg:px-8">
        {children}
      </main>
    </div>
  )
}

export default AdminLayout
