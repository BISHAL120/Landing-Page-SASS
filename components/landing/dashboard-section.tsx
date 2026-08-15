import { HugeiconsIcon } from "@hugeicons/react"
import {
  Analytics01Icon,
  ArrowUpRight01Icon,
  BoxIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ChartLineIcon,
  DollarSignIcon,
  GlobeIcon,
  GridIcon,
  HexagonIcon,
  Home01Icon,
  Menu01Icon,
  Package01Icon,
  ReceiptTextIcon,
  Settings01Icon,
  ShoppingCart01Icon,
  SignalIcon,
  UserGroupIcon,
  UserIcon,
} from "@hugeicons/core-free-icons"

const SIDEBAR_ITEMS = [
  { label: "Overview", icon: Home01Icon, active: true },
  { label: "Orders", icon: ReceiptTextIcon },
  { label: "Customers", icon: UserGroupIcon },
  { label: "Analytics", icon: ChartLineIcon },
  { label: "Domains", icon: GlobeIcon },
  { label: "Products", icon: Package01Icon },
  { label: "Store Settings", icon: Settings01Icon },
]

const METRICS = [
  { label: "Total Revenue", value: "$48,560", change: "12.4%", icon: DollarSignIcon },
  { label: "Orders", value: "432", change: "8.7%", icon: ShoppingCart01Icon },
  { label: "Conversion Rate", value: "3.24%", change: "0.6%", icon: SignalIcon },
] as const

const ORDERS = [
  { id: "#1024", customer: "Alex Johnson", total: "$129.00", status: "Paid", date: "May 31" },
  { id: "#1023", customer: "Sarah Williams", total: "$89.00", status: "Paid", date: "May 31" },
  { id: "#1022", customer: "Michael Brown", total: "$199.00", status: "Paid", date: "May 30" },
  { id: "#1021", customer: "Emily Davis", total: "$79.00", status: "Paid", date: "May 30" },
  { id: "#1020", customer: "David Wilson", total: "$149.00", status: "Paid", date: "May 29" },
]

const SALES_SOURCES = [
  { label: "Direct", percent: "45%", amount: "$21,852", color: "#FF5C00" },
  { label: "Search", percent: "30%", amount: "$14,568", color: "#3A3A3A" },
  { label: "Social", percent: "15%", amount: "$7,284", color: "#6B6B6B" },
  { label: "Other", percent: "10%", amount: "$4,856", color: "#262626" },
]

const FEATURE_CARDS = [
  { title: "Overview", description: "Get a snapshot of your business.", icon: ChartLineIcon },
  { title: "Products", description: "Manage your product inventory.", icon: Package01Icon },
  { title: "Orders", description: "View and fulfill orders.", icon: BoxIcon },
  { title: "Customers", description: "Manage customer details.", icon: UserIcon },
  { title: "Analytics", description: "Track sales and conversion.", icon: Analytics01Icon },
  { title: "Domains", description: "Connect your custom domain.", icon: GlobeIcon },
]

const DONUT_SEGMENTS = [
  { percent: 45, color: "#FF5C00" },
  { percent: 30, color: "#3A3A3A" },
  { percent: 15, color: "#6B6B6B" },
  { percent: 10, color: "#262626" },
]

function Sparkline({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 100 32"
      fill="none"
      aria-hidden="true"
      className={className}
      preserveAspectRatio="none"
    >
      <path
        d="M2 26 C 14 24, 20 18, 32 19 C 44 20, 50 12, 62 12 C 74 12, 80 6, 98 4"
        stroke="#FF5C00"
        strokeWidth="2.5"
        strokeLinecap="round"
      />
    </svg>
  )
}

function DonutChart() {
  const radius = 15.915
  const circumference = 2 * Math.PI * radius
  const totalDash = DONUT_SEGMENTS.reduce((sum, segment) => sum + (segment.percent / 100) * circumference, 0)
  // Each segment starts where the previous one ends: offset = 25 (12 o'clock) minus the sum of preceding dash lengths
  const segmentsWithOffset = DONUT_SEGMENTS.map((segment, index) => {
    const dash = (segment.percent / 100) * circumference
    const precedingDash = DONUT_SEGMENTS.slice(0, index).reduce((sum, s) => sum + (s.percent / 100) * circumference, 0)
    return { dash, offset: 25 - precedingDash, color: segment.color }
  })

  return (
    <svg viewBox="0 0 42 42" className="size-32 sm:size-36" aria-hidden="true">
      {segmentsWithOffset.map((segment) => (
        <circle
          key={segment.color}
          cx="21"
          cy="21"
          r={radius}
          fill="none"
          stroke={segment.color}
          strokeWidth="5.5"
          strokeDasharray={`${segment.dash} ${totalDash - segment.dash}`}
          strokeDashoffset={segment.offset}
        />
      ))}
    </svg>
  )
}

function DashboardWindow() {
  return (
    <div className="overflow-hidden rounded-2xl border border-[#FF5C00]/25 bg-[#0a0a0a] shadow-[0_0_80px_rgba(0,0,0,0.8),0_0_40px_rgba(255,92,0,0.15)]">
      {/* Browser chrome */}
      <div className="flex items-center gap-3 border-b border-white/10 bg-[#0d0d0d] px-4 py-3">
        <div className="flex shrink-0 gap-1.5">
          <span className="size-3 rounded-full bg-[#FF5F57]" />
          <span className="size-3 rounded-full bg-[#FEBC2E]" />
          <span className="size-3 rounded-full bg-[#28C840]" />
        </div>
        <div className="mx-auto flex min-w-0 items-center gap-2 rounded-md bg-[#1a1a1a] px-4 py-1.5 text-xs text-white/70">
          <span className="truncate">app.launchlayer.store/dashboard</span>
        </div>
        <div className="flex shrink-0 items-center justify-center text-white/70">
          <HugeiconsIcon icon={Menu01Icon} className="size-4" strokeWidth={2} />
        </div>
      </div>

      <div className="flex">
        {/* Sidebar */}
        <aside className="hidden w-52 shrink-0 flex-col border-r border-white/10 bg-[#0d0d0d] p-4 md:flex">
          <div className="flex items-center gap-2">
            <span className="flex size-6 items-center justify-center rounded-md bg-[#FF5C00]">
              <HugeiconsIcon icon={GridIcon} className="size-3.5 text-white" strokeWidth={2} />
            </span>
            <span className="text-sm font-semibold tracking-tight text-white">
              Launch<span className="text-[#FF5C00]">Layer</span>
            </span>
          </div>

          <nav className="mt-6 space-y-1" aria-label="Dashboard">
            {SIDEBAR_ITEMS.map((item) => (
              <div
                key={item.label}
                className={
                  item.active
                    ? "flex items-center gap-2.5 rounded-lg bg-[#FF5C00] px-3 py-2 text-sm font-medium text-white"
                    : "flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium text-white/60 transition-colors hover:text-white"
                }
              >
                <HugeiconsIcon icon={item.icon} className="size-4" strokeWidth={2} />
                {item.label}
              </div>
            ))}
          </nav>

          <div className="mt-auto rounded-lg border border-white/10 bg-white/5 p-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-white">Sonic One Store</span>
              <HugeiconsIcon icon={ChevronDownIcon} className="size-3.5 text-white/60" strokeWidth={2} />
            </div>
            <p className="mt-0.5 text-[11px] text-white/50">sonicone.store</p>
          </div>
        </aside>

        {/* Main content */}
        <div className="min-w-0 flex-1 bg-[#0a0a0a]">
          {/* Top bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 px-5 py-4 sm:px-6">
            <div>
              <p className="text-sm font-semibold text-white">Welcome back, LaunchLayer</p>
              <p className="mt-0.5 text-xs text-white/50">
                Here&apos;s what&apos;s happening with your store today.
              </p>
            </div>
            <div className="flex items-center gap-2 rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-xs font-medium text-white/80">
              <span className="hidden sm:inline">May 1 - May 31</span>
              <span className="sm:hidden">May 1 - 31</span>
              <HugeiconsIcon icon={ChevronDownIcon} className="size-3.5 text-white/60" strokeWidth={2} />
            </div>
          </div>

          <div className="space-y-4 p-4 sm:p-6">
            {/* Metric cards */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              {METRICS.map((metric) => (
                <div
                  key={metric.label}
                  className="rounded-xl border border-white/10 bg-[#121212] p-4"
                >
                  <div className="flex items-center justify-between">
                    <p className="text-xs font-medium text-white/60">{metric.label}</p>
                    <HugeiconsIcon icon={metric.icon} className="size-4 text-[#FF5C00]" strokeWidth={2} />
                  </div>
                  <div className="mt-2 flex items-end justify-between gap-2">
                    <div>
                      <p className="text-2xl font-semibold tracking-tight text-white">
                        {metric.value}
                      </p>
                      <p className="mt-1 flex items-center gap-1 text-[11px] font-medium text-emerald-400">
                        <HugeiconsIcon icon={ArrowUpRight01Icon} className="size-3" strokeWidth={2} />
                        {metric.change} vs Apr 1 - Apr 30
                      </p>
                    </div>
                    <Sparkline className="h-8 w-20 shrink-0" />
                  </div>
                </div>
              ))}
            </div>

            {/* Orders + donut */}
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-5">
              {/* Recent orders */}
              <div className="rounded-xl border border-white/10 bg-[#121212] lg:col-span-3">
                <div className="flex items-center justify-between border-b border-white/10 px-4 py-3">
                  <p className="text-sm font-semibold text-white">Recent Orders</p>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead>
                      <tr className="border-b border-white/10 text-[11px] tracking-wide text-white/40">
                        <th className="px-4 py-2.5 font-medium">Order ID</th>
                        <th className="px-4 py-2.5 font-medium">Customer</th>
                        <th className="px-4 py-2.5 font-medium">Total</th>
                        <th className="px-4 py-2.5 font-medium">Status</th>
                        <th className="hidden px-4 py-2.5 font-medium sm:table-cell">Date</th>
                      </tr>
                    </thead>
                    <tbody>
                      {ORDERS.map((order) => (
                        <tr
                          key={order.id}
                          className="border-b border-white/5 text-white/80 last:border-0"
                        >
                          <td className="px-4 py-2.5 font-medium text-white">{order.id}</td>
                          <td className="px-4 py-2.5">{order.customer}</td>
                          <td className="px-4 py-2.5">{order.total}</td>
                          <td className="px-4 py-2.5">
                            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-400">
                              {order.status}
                            </span>
                          </td>
                          <td className="hidden px-4 py-2.5 text-white/50 sm:table-cell">
                            {order.date}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="border-t border-white/10 p-3">
                  <button
                    type="button"
                    className="inline-flex items-center gap-1.5 rounded-lg bg-white/5 px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-white/10"
                  >
                    View All Orders
                    <HugeiconsIcon icon={ChevronRightIcon} className="size-3.5" strokeWidth={2} />
                  </button>
                </div>
              </div>

              {/* Sales by source */}
              <div className="rounded-xl border border-white/10 bg-[#121212] lg:col-span-2">
                <div className="border-b border-white/10 px-4 py-3">
                  <p className="text-sm font-semibold text-white">Sales by Source</p>
                </div>
                <div className="flex items-center gap-6 p-4 sm:p-5">
                  <DonutChart />
                  <ul className="min-w-0 flex-1 space-y-3">
                    {SALES_SOURCES.map((source) => (
                      <li key={source.label} className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <span
                            className="size-2.5 shrink-0 rounded-full"
                            style={{ backgroundColor: source.color }}
                          />
                          <span className="truncate text-xs text-white/70">{source.label}</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-medium text-white">{source.percent}</span>
                          <span className="hidden text-xs text-white/40 sm:inline">
                            {source.amount}
                          </span>
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

function BackgroundArcs() {
  return (
    <svg
      aria-hidden
      viewBox="0 0 1600 600"
      preserveAspectRatio="none"
      className="pointer-events-none absolute left-1/2 top-1/2 -z-10 h-[340px] w-screen -translate-x-1/2 -translate-y-1/2 sm:h-[400px] lg:h-[600px]"
    >
      <defs>
        <filter id="dashboard-arc-glow" x="-20%" y="-200%" width="140%" height="500%">
          <feGaussianBlur stdDeviation="16" result="blur" />
        </filter>
      </defs>
      <path
        d="M-50 500 C 300 300, 550 260, 850 260 C 1150 260, 1400 350, 1700 500"
        stroke="#FF5C00"
        strokeWidth="36"
        fill="none"
        filter="url(#dashboard-arc-glow)"
        opacity="0.95"
      />
      <path
        d="M-50 500 C 300 300, 550 260, 850 260 C 1150 260, 1400 350, 1700 500"
        stroke="#FF5C00"
        strokeWidth=".5"
        fill="none"
        opacity="0.5"
      />
    </svg>
  )
}

export function DashboardSection() {
  return (
    <section
      id="dashboard"
      aria-labelledby="dashboard-heading"
      className="relative isolate overflow-hidden bg-black px-5 py-16 sm:px-8 lg:px-12 lg:py-24"
    >
      <h2 id="dashboard-heading" className="sr-only">
        Everything in one place
      </h2>
      <BackgroundArcs />

      <div className="relative mx-auto max-w-[1440px]">
        {/* Intro */}
        <div className="mx-auto max-w-3xl text-center">
          <span className="mx-auto flex size-12 items-center justify-center rounded-xl bg-[#FF5C00] shadow-[0_0_30px_rgba(255,92,0,0.5)]">
            <HugeiconsIcon icon={HexagonIcon} className="size-6 text-white" strokeWidth={2} />
          </span>
          <h2 className="mt-5 text-3xl font-semibold tracking-tight text-white sm:text-4xl lg:text-5xl">
            Everything in One Place
          </h2>
          <p className="mt-4 text-base text-pretty text-white/60 sm:text-lg">
            Run Your Store with Confidence
          </p>
        </div>

        {/* Dashboard mockup */}
        <div className="relative mx-auto mt-12 w-full max-w-6xl sm:mt-16">
          <DashboardWindow />
        </div>

        {/* Feature cards */}
        <div className="mx-auto mt-12 grid max-w-6xl grid-cols-1 gap-4 sm:grid-cols-3 sm:gap-5">
          {FEATURE_CARDS.map((card) => (
            <div
              key={card.title}
              className="flex items-center gap-4 rounded-2xl border border-white/10 bg-[#121212] p-5 transition-colors hover:border-[#FF5C00]/40"
            >
              <HugeiconsIcon icon={card.icon} className="size-6 shrink-0 text-[#FF5C00]" strokeWidth={2} />
              <div className="min-w-0">
                <p className="text-base font-semibold text-white">{card.title}</p>
                <p className="mt-0.5 text-sm text-white/60">{card.description}</p>
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  )
}
