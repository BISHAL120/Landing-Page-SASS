import { cn } from "@/lib/utils"

/**
 * Loading placeholders for the dashboard.
 *
 * Two boundaries use these. The one at `/dashboard` covers a cold load, where
 * the layout itself - the header and the sidebar - is still being resolved, so
 * it has to stand in for the whole shell. The one inside `[workspaceSlug]`
 * covers movement between dashboard pages, where the shell is already on screen
 * and only the page content is missing.
 *
 * They mirror the real layout deliberately: the same container widths, the same
 * grid column counts, the same card padding and row heights. A skeleton that
 * does not match the page it stands in for moves everything when the content
 * arrives, which reads as a glitch rather than as loading.
 *
 * `animate-pulse` is applied by the caller on the outermost element, not here,
 * so a page skeleton nested inside the shell skeleton does not end up pulsing
 * twice over and look darker than the rest.
 */

/** A single placeholder bar or block. */
function Block({ className }: { className?: string }) {
  return <div className={cn("rounded bg-white/[0.07]", className)} />
}

/**
 * A section heading placeholder.
 *
 * Wrapped in a `h-5` row because the real heading is `text-sm` with a 20px line
 * box: sizing the bar alone would pull everything below it up by four pixels.
 */
function SectionHeadingSkeleton({ width }: { width: string }) {
  return (
    <div className="flex h-5 items-center">
      <Block className={cn("h-3.5", width)} />
    </div>
  )
}

function StoreCardSkeleton() {
  return (
    <div className="flex flex-col gap-4 rounded-xl border border-white/10 bg-[#121212] p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-2">
          <Block className="h-5 w-32" />
          <Block className="h-4 w-44" />
        </div>
        <Block className="h-6 w-20 rounded-md" />
      </div>

      {/* The address chip, then Visit and Copy. */}
      <div className="flex flex-wrap items-center gap-2">
        <Block className="h-7 w-44 rounded-md" />
        <Block className="h-8 w-24 rounded-lg" />
        <Block className="h-8 w-16 rounded-lg" />
      </div>

      {/* Open, Edit page, Product. */}
      <div className="flex flex-wrap items-center gap-2">
        <Block className="h-8 w-16 rounded-lg" />
        <Block className="h-8 w-20 rounded-lg" />
        <Block className="h-8 w-20 rounded-lg" />
      </div>
    </div>
  )
}

function StatCardSkeleton() {
  return (
    <div className="rounded-xl border border-white/10 bg-[#121212] p-4">
      <div className="flex h-5 items-center gap-2">
        <Block className="size-3.5 rounded-sm" />
        <Block className="h-4 w-24" />
      </div>
      <Block className="mt-2 h-8 w-16" />
      <Block className="mt-1.5 h-4 w-28" />
    </div>
  )
}

function MeterSkeleton() {
  return (
    <div className="rounded-xl border border-white/10 bg-[#121212] p-4">
      <div className="flex items-baseline justify-between gap-3">
        <Block className="h-5 w-20" />
        <Block className="h-4 w-16" />
      </div>
      <Block className="mt-3 h-1.5 rounded-full" />
    </div>
  )
}

/** The divided rows used by both the plan features and the team list. */
function ListCardSkeleton({ rows }: { rows: number }) {
  return (
    <ul className="flex flex-col divide-y divide-white/[0.06] rounded-xl border border-white/10 bg-[#121212]">
      {Array.from({ length: rows }, (_, index) => (
        <li
          key={index}
          className="flex items-center justify-between gap-4 px-4 py-3"
        >
          <Block className="h-5 w-28" />
          <Block className="h-4 w-12" />
        </li>
      ))}
    </ul>
  )
}

/** The workspace nav, at the widths its real labels are. */
const NAV_LABEL_WIDTHS = [
  "w-20", // Overview
  "w-14", // Stores
  "w-14", // Orders
  "w-20", // Customers
  "w-16", // Analytics
  "w-24", // Marketplace
  "w-14", // Billing
  "w-10", // Team
  "w-16", // Settings
]

/**
 * Stands in for the sticky header and the sidebar.
 *
 * Only used on a cold load, where the shell's own data is still being read. It
 * reproduces the shell's geometry so the sidebar does not appear from nowhere
 * and shove the page sideways when the real one renders.
 */
export function DashboardShellSkeleton({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <div className="min-h-svh animate-pulse bg-[#0a0a0a] text-white">
      <header className="sticky top-0 z-40 h-[var(--dashboard-header)] border-b border-white/10 bg-[#0a0a0a]/90 backdrop-blur">
        <div className="flex h-full items-center justify-between px-5 lg:px-8">
          <div className="flex items-center gap-2">
            <Block className="size-8 rounded-lg" />
            <Block className="h-4 w-24" />
          </div>
          <div className="flex items-center gap-3">
            <Block className="h-5 w-14 rounded-md" />
            <Block className="h-8 w-20 rounded-lg" />
          </div>
        </div>
      </header>

      <div className="mx-auto flex max-w-[1400px] flex-col gap-8 px-5 py-8 lg:flex-row lg:px-8">
        <aside className="lg:w-56 lg:shrink-0">
          <div className="mb-6 flex flex-col gap-2">
            <Block className="h-5 w-32" />
            <Block className="h-4 w-16" />
          </div>

          <div className="flex flex-col gap-0.5">
            {NAV_LABEL_WIDTHS.map((width, index) => (
              <div
                key={index}
                className="flex items-center gap-2.5 rounded-lg px-3 py-2"
              >
                <Block className="size-4 rounded-sm" />
                <Block className={cn("h-4", width)} />
              </div>
            ))}
          </div>

          <div className="mt-4 flex flex-col gap-3 border-t border-white/10 pt-4">
            <div className="flex items-center gap-2.5 px-3 py-2">
              <Block className="size-4 rounded-sm" />
              <Block className="h-4 w-28" />
            </div>
            <Block className="h-16 rounded-lg border border-white/10 bg-white/[0.02]" />
          </div>
        </aside>

        <main className="min-w-0 flex-1">{children}</main>
      </div>
    </div>
  )
}

/** Stands in for the workspace overview. */
export function WorkspacePageSkeleton() {
  return (
    <div className="flex flex-col gap-8">
      {/* Title, description, plan badges and the create button. */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex flex-col gap-2">
          <Block className="h-8 w-52 rounded-lg" />
          <Block className="h-5 w-40" />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Block className="h-6 w-16 rounded-md" />
          <Block className="h-6 w-20 rounded-md" />
          <Block className="h-9 w-28 rounded-lg" />
        </div>
      </div>

      {/* Your stores. */}
      <div className="flex flex-col gap-4">
        <SectionHeadingSkeleton width="w-24" />
        <div className="grid gap-4 xl:grid-cols-2">
          <StoreCardSkeleton />
          <StoreCardSkeleton />
        </div>
      </div>

      {/* Activity. */}
      <div className="flex flex-col gap-4">
        <SectionHeadingSkeleton width="w-20" />
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <StatCardSkeleton />
          <StatCardSkeleton />
          <StatCardSkeleton />
          <StatCardSkeleton />
        </div>
      </div>

      {/* Usage this period. */}
      <div className="flex flex-col gap-4">
        <SectionHeadingSkeleton width="w-32" />
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          <MeterSkeleton />
          <MeterSkeleton />
          <MeterSkeleton />
        </div>
      </div>

      {/* Your plan and Team. */}
      <div className="grid gap-8 lg:grid-cols-2">
        <div className="flex flex-col gap-4">
          <SectionHeadingSkeleton width="w-20" />
          <ListCardSkeleton rows={4} />
        </div>
        <div className="flex flex-col gap-4">
          <SectionHeadingSkeleton width="w-14" />
          <ListCardSkeleton rows={1} />
        </div>
      </div>

      {/* Next. */}
      <div className="flex flex-col gap-4 rounded-xl border border-dashed border-white/15 p-5">
        <SectionHeadingSkeleton width="w-12" />
        <Block className="h-5 w-full max-w-lg" />
        <Block className="h-11 w-44 rounded-lg" />
      </div>
    </div>
  )
}

/** The back link and title every store route opens with. */
function PageHeadingSkeleton({ subtitle = true }: { subtitle?: boolean }) {
  return (
    <div>
      <div className="flex h-5 items-center">
        <Block className="h-4 w-32" />
      </div>
      <div className="mt-4 flex flex-col gap-2">
        <Block className="h-8 w-56 rounded-lg" />
        {subtitle && <Block className="h-5 w-72" />}
      </div>
    </div>
  )
}

/** Stores list: title, allowance summary, then the store rows. */
export function StoresListSkeleton() {
  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex flex-col gap-2">
          <Block className="h-8 w-28 rounded-lg" />
          <Block className="h-5 w-40" />
        </div>
        <Block className="h-10 w-32 rounded-lg" />
      </div>

      <div className="flex flex-col gap-3">
        {[0, 1].map((index) => (
          <div
            key={index}
            className="flex flex-col gap-3 rounded-xl border border-white/10 bg-[#121212] p-4"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex flex-col gap-2">
                <Block className="h-5 w-32" />
                <Block className="h-4 w-44" />
              </div>
              <Block className="h-6 w-20 rounded-md" />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Block className="h-7 w-44 rounded-md" />
              <Block className="h-8 w-24 rounded-lg" />
              <Block className="h-8 w-16 rounded-lg" />
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

/** Store creation and the product form: a heading and one card of fields. */
export function FormPageSkeleton({
  fieldRows = 4,
  maxWidth = "max-w-lg",
}: {
  fieldRows?: number
  maxWidth?: string
}) {
  return (
    <div className="flex flex-col gap-8">
      <PageHeadingSkeleton />

      <div
        className={cn(
          "rounded-xl border border-white/10 bg-[#121212] p-5 sm:p-6",
          maxWidth
        )}
      >
        <div className="flex flex-col gap-5">
          {Array.from({ length: fieldRows }, (_, index) => (
            <div key={index} className="flex flex-col gap-2">
              <Block className="h-4 w-24" />
              <Block className="h-11 rounded-lg" />
            </div>
          ))}
          <Block className="h-10 w-36 rounded-lg" />
        </div>
      </div>
    </div>
  )
}

/** Store detail: the header, the setup checklist, then two columns. */
export function StoreDetailSkeleton() {
  return (
    <div className="flex flex-col gap-8">
      <div>
        <div className="flex h-5 items-center">
          <Block className="h-4 w-32" />
        </div>
        <div className="mt-4 flex flex-wrap items-start justify-between gap-4">
          <div className="flex flex-col gap-2">
            <Block className="h-8 w-44 rounded-lg" />
            <Block className="h-5 w-52" />
          </div>
          <Block className="h-6 w-24 rounded-md" />
        </div>
      </div>

      <div className="flex flex-col gap-4">
        <SectionHeadingSkeleton width="w-28" />
        <ul className="flex flex-col divide-y divide-white/[0.06] rounded-xl border border-white/10 bg-[#121212]">
          {[0, 1, 2, 3].map((index) => (
            <li key={index} className="flex items-center gap-4 px-4 py-4">
              <Block className="size-5 rounded-full" />
              <div className="flex flex-1 flex-col gap-2">
                <Block className="h-4 w-40" />
                <Block className="h-4 w-64" />
              </div>
            </li>
          ))}
        </ul>
      </div>

      <div className="grid gap-8 lg:grid-cols-2">
        <div className="flex flex-col gap-4">
          <SectionHeadingSkeleton width="w-20" />
          <Block className="h-44 rounded-xl border border-white/10 bg-[#121212]" />
        </div>
        <div className="flex flex-col gap-4">
          <SectionHeadingSkeleton width="w-20" />
          <ListCardSkeleton rows={2} />
          <Block className="h-10 w-32 rounded-lg" />
        </div>
      </div>
    </div>
  )
}

/** Page editor: the publish bar, the section list and the preview pane. */
export function EditorSkeleton() {
  return (
    <div className="flex flex-col gap-8">
      <PageHeadingSkeleton />

      <div className="flex flex-col gap-4">
        <Block className="h-14 rounded-xl border border-white/10 bg-[#121212]" />

        <div className="grid gap-6 xl:grid-cols-2">
          <div className="flex flex-col gap-3">
            <Block className="h-8 w-40 rounded-lg" />
            {[0, 1, 2].map((index) => (
              <Block
                key={index}
                className="h-24 rounded-xl border border-white/10 bg-[#121212]"
              />
            ))}
          </div>

          <Block className="h-96 rounded-xl border border-white/10 bg-[#121212]" />
        </div>
      </div>
    </div>
  )
}

/**
 * A list of records: orders or customers.
 *
 * Both pages are a title, a row of controls and then rows of the same shape, so
 * one skeleton serves them - with the control row optional, because only one of
 * them filters.
 */
export function ListPageSkeleton({
  rows = 6,
  showControls = true,
}: {
  rows?: number
  showControls?: boolean
}) {
  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex flex-col gap-2">
          <Block className="h-8 w-32 rounded-lg" />
          <Block className="h-5 w-44" />
        </div>
        {showControls && <Block className="h-9 w-40 rounded-lg" />}
      </div>

      {showControls && (
        <div className="flex flex-wrap items-center gap-2">
          {["w-12", "w-28", "w-16", "w-24", "w-24"].map((width, index) => (
            <Block key={index} className={cn("h-8 rounded-lg", width)} />
          ))}
        </div>
      )}

      <ul className="flex flex-col divide-y divide-white/[0.06] rounded-xl border border-white/10 bg-[#121212]">
        {Array.from({ length: rows }, (_, index) => (
          <li
            key={index}
            className="flex flex-wrap items-center justify-between gap-4 px-4 py-3.5"
          >
            <div className="flex flex-col gap-1.5">
              <Block className="h-4 w-32" />
              <Block className="h-4 w-40" />
              <Block className="h-3 w-28" />
            </div>
            <div className="flex items-center gap-4">
              <Block className="h-6 w-24 rounded-md" />
              <Block className="h-4 w-20" />
            </div>
          </li>
        ))}
      </ul>
    </div>
  )
}

/**
 * A single record with its detail down the page: an order or a customer.
 *
 * Same two-column arrangement as both detail pages - the record on the left and
 * the things you act on beside it.
 */
export function DetailPageSkeleton() {
  return (
    <div className="flex flex-col gap-8">
      <div>
        <div className="flex h-5 items-center">
          <Block className="h-4 w-32" />
        </div>
        <div className="mt-4 flex flex-wrap items-start justify-between gap-4">
          <div className="flex flex-col gap-2">
            <Block className="h-7 w-56 rounded-lg" />
            <Block className="h-5 w-64" />
          </div>
          <div className="flex items-center gap-3">
            <Block className="h-6 w-28 rounded-md" />
            <Block className="h-6 w-20" />
          </div>
        </div>
      </div>

      <div className="grid gap-8 lg:grid-cols-3">
        <div className="flex flex-col gap-4 lg:col-span-2">
          <SectionHeadingSkeleton width="w-16" />
          <ListCardSkeleton rows={3} />
          <SectionHeadingSkeleton width="w-20" />
          <ListCardSkeleton rows={2} />
        </div>

        <div className="flex flex-col gap-4">
          <SectionHeadingSkeleton width="w-24" />
          <Block className="h-32 rounded-xl border border-white/10 bg-[#121212]" />
          <SectionHeadingSkeleton width="w-20" />
          <Block className="h-24 rounded-xl border border-white/10 bg-[#121212]" />
        </div>
      </div>
    </div>
  )
}
