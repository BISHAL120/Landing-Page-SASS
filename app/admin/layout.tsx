import { AdminBreadcrumb } from "@/components/admin/admin-breadcrumb"
import { AdminSidebar } from "@/components/admin/admin-sidebar"
import { Separator } from "@/components/ui/separator"
import {
  SidebarInset,
  SidebarProvider,
  SidebarTrigger,
} from "@/components/ui/sidebar"
import { requirePlatformAdmin } from "@/lib/admin/guard"

/**
 * The operator area.
 *
 * Deliberately not the dashboard shell: it belongs to nobody's workspace, and
 * reusing that chrome would put a workspace name above a page that ignores
 * workspaces entirely.
 *
 * Built on the shadcn `sidebar-07` block: a sidebar that collapses to icons,
 * grouped navigation, and a breadcrumb header. The palette is pinned on this
 * wrapper rather than in `globals.css`, so the admin area is dark with the
 * product's orange whatever the visitor's theme is, and every merchant-facing
 * surface is left untouched.
 */
const ADMIN_THEME = {
  "--background": "#0a0a0a",
  "--foreground": "#ffffff",
  "--card": "#121212",
  "--card-foreground": "#ffffff",
  "--popover": "#121212",
  "--popover-foreground": "#ffffff",
  "--primary": "#FF5C00",
  "--primary-foreground": "#ffffff",
  "--secondary": "rgba(255, 255, 255, 0.06)",
  "--secondary-foreground": "#ffffff",
  "--muted": "rgba(255, 255, 255, 0.06)",
  "--muted-foreground": "rgba(255, 255, 255, 0.5)",
  "--accent": "rgba(255, 255, 255, 0.06)",
  "--accent-foreground": "#ffffff",
  "--border": "rgba(255, 255, 255, 0.1)",
  "--input": "rgba(255, 255, 255, 0.12)",
  "--ring": "rgba(255, 92, 0, 0.4)",
  "--sidebar": "#0f0f0f",
  "--sidebar-foreground": "rgba(255, 255, 255, 0.65)",
  "--sidebar-primary": "#FF5C00",
  "--sidebar-primary-foreground": "#ffffff",
  "--sidebar-accent": "rgba(255, 255, 255, 0.07)",
  "--sidebar-accent-foreground": "#ffffff",
  "--sidebar-border": "rgba(255, 255, 255, 0.08)",
  "--sidebar-ring": "#FF5C00",
} as React.CSSProperties

const AdminLayout = async ({ children }: { children: React.ReactNode }) => {
  const operator = await requirePlatformAdmin()

  return (
    <div className="dark bg-background text-foreground" style={ADMIN_THEME}>
      <SidebarProvider>
        <AdminSidebar email={operator.email ?? "operator"} />

        <SidebarInset className="bg-background">
          <header className="sticky top-0 z-30 flex h-[var(--dashboard-header)] shrink-0 items-center gap-2 border-b border-white/10 bg-[#0a0a0a]/90 px-4 backdrop-blur">
            <SidebarTrigger className="-ml-1 text-white/60 hover:bg-white/5 hover:text-white" />
            <Separator
              orientation="vertical"
              className="mr-2 data-[orientation=vertical]:h-4"
            />
            <AdminBreadcrumb />
          </header>

          <div className="mx-auto flex w-full max-w-[1400px] flex-col gap-8 px-5 py-8 lg:px-8">
            {children}
          </div>
        </SidebarInset>
      </SidebarProvider>
    </div>
  )
}

export default AdminLayout
