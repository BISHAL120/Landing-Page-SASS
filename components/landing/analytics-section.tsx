import Link from "next/link"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  ArrowUp01Icon,
  BarChartIcon,
  Calendar01Icon,
  Chat01Icon,
  ChevronDownIcon,
  DollarSignIcon,
  FunnelIcon,
  GlobeIcon,
  Mail01Icon,
  Search01Icon,
  ShoppingBag01Icon,
  UserIcon,
} from "@hugeicons/core-free-icons"

const FEATURES = [
  { label: "Sales & revenue", icon: BarChartIcon },
  { label: "Traffic sources", icon: UserIcon },
  { label: "Conversion funnel", icon: FunnelIcon },
  { label: "Top products", icon: ShoppingBag01Icon },
]

const STATS = [
  { label: "Revenue", value: "$24,560", change: "8.4%" },
  { label: "Orders", value: "432", change: "4.7%" },
  { label: "Average Order", value: "$56.85", change: "6.1%" },
  { label: "Conversion Rate", value: "3.24%", change: "0.8%" },
] as const

const FUNNEL = [
  { label: "Sessions", value: "12,842", percent: "100%" },
  { label: "Product Views", value: "4,392", percent: "34.2%" },
  { label: "Add to Cart", value: "1,421", percent: "11.1%" },
  { label: "Checkout", value: "643", percent: "5.0%" },
  { label: "Purchases", value: "432", percent: "3.4%" },
]

const TOP_SOURCES = [
  { label: "Direct", revenue: "$8,542", change: "+9.6%", icon: GlobeIcon },
  { label: "Organic Search", revenue: "$6,230", change: "+8.1%", icon: Search01Icon },
  { label: "Paid Search", revenue: "$4,210", change: "+6.3%", icon: DollarSignIcon },
  { label: "Social Media", revenue: "$2,310", change: "+3.7%", icon: Chat01Icon },
  { label: "Email", revenue: "$1,268", change: "+5.4%", icon: Mail01Icon },
]

const TOP_PRODUCTS = [
  { label: "Sonic One Headphones", revenue: "$12,460", thumb: "#FF5C00" },
  { label: "Travel Backpack", revenue: "$4,230", thumb: "#4A7DFF" },
  { label: "Wireless Charger", revenue: "$3,120", thumb: "#2EC4B6" },
  { label: "Audio Cable", revenue: "$2,790", thumb: "#9B5DE5" },
  { label: "Glow Light", revenue: "$1,960", thumb: "#F5A524" },
]

const FUNNEL_COLORS = [
  "#FF5C00",
  "#FF7A1A",
  "#FF8F3F",
  "#FFA366",
  "#6B6B6B",
]

const REVENUE_LINE = "M0 150 C 60 140, 90 120, 140 122 C 190 124, 230 90, 280 92 C 330 94, 370 55, 420 52 C 470 49, 510 30, 560 20"
const LAST_PERIOD_LINE = "M0 160 C 60 155, 100 135, 150 138 C 200 141, 240 115, 290 118 C 340 121, 390 90, 440 92 C 490 94, 530 70, 560 62"

function Sparkline({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 100 32" fill="none" aria-hidden="true" className={className} preserveAspectRatio="none">
      <path
        d="M2 26 C 14 24, 20 18, 32 19 C 44 20, 50 12, 62 12 C 74 12, 80 6, 98 4"
        stroke="#FF5C00"
        strokeWidth="2.5"
        strokeLinecap="round"
      />
    </svg>
  )
}

function StatCards() {
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {STATS.map((stat) => (
        <div key={stat.label} className="rounded-xl border border-white/10 bg-[#121212] p-3.5 sm:p-4">
          <p className="text-xs font-medium text-white/60">{stat.label}</p>
          <div className="mt-2 flex items-end justify-between gap-2">
            <div>
              <p className="text-xl font-semibold tracking-tight text-white sm:text-2xl">
                {stat.value}
              </p>
              <p className="mt-1 flex items-center gap-1 text-[11px] font-medium text-emerald-400">
                <HugeiconsIcon icon={ArrowUp01Icon} className="size-3" strokeWidth={2} />
                {stat.change}
              </p>
            </div>
            <Sparkline className="h-8 w-14 shrink-0 sm:w-16" />
          </div>
        </div>
      ))}
    </div>
  )
}

function RevenueChart() {
  return (
    <div className="rounded-xl border border-white/10 bg-[#121212] p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-semibold text-white">Revenue</p>
        <div className="flex items-center gap-4 text-xs text-white/60">
          <span className="flex items-center gap-1.5">
            <span className="size-2 rounded-full bg-[#FF5C00]" />
            This Period
          </span>
          <span className="flex items-center gap-1.5">
            <span className="size-2 rounded-full bg-white/30" />
            Last Period
          </span>
        </div>
      </div>

      <svg viewBox="0 0 560 190" fill="none" className="mt-4 h-40 w-full sm:h-44" aria-hidden="true" preserveAspectRatio="none">
        <defs>
          <linearGradient id="revenue-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#FF5C00" stopOpacity="0.35" />
            <stop offset="100%" stopColor="#FF5C00" stopOpacity="0" />
          </linearGradient>
        </defs>
        {/* grid lines */}
        {[40, 80, 120, 160].map((y) => (
          <line key={y} x1="0" y1={y} x2="560" y2={y} stroke="white" strokeOpacity="0.06" strokeWidth="1" />
        ))}
        {/* last period dashed line */}
        <path d={LAST_PERIOD_LINE} stroke="#8A8A8A" strokeWidth="2" strokeDasharray="6 5" strokeLinecap="round" />
        {/* this period area fill */}
        <path
          d={`${REVENUE_LINE} L 560 190 L 0 190 Z`}
          fill="url(#revenue-fill)"
        />
        {/* this period line */}
        <path d={REVENUE_LINE} stroke="#FF5C00" strokeWidth="2.5" strokeLinecap="round" />
      </svg>

      {/* axis labels */}
      <div className="mt-2 flex items-center justify-between text-[10px] text-white/40">
        <span>May 1</span>
        <span>May 8</span>
        <span>May 15</span>
        <span>May 22</span>
        <span>May 31</span>
      </div>
      <div className="mt-3 flex items-center justify-between border-t border-white/10 pt-3 text-[11px] text-white/40">
        <span>$0</span>
        <span>$10K</span>
        <span>$20K</span>
        <span>$30K</span>
        <span>$40K</span>
      </div>
    </div>
  )
}

function FunnelChart() {
  return (
    <div className="rounded-xl border border-white/10 bg-[#121212] p-4 sm:p-5">
      <p className="text-sm font-semibold text-white">Conversion Funnel</p>
      <div className="mt-4 space-y-2.5">
        {FUNNEL.map((stage, index) => (
          <div key={stage.label} className="flex items-center gap-3">
            <div
              className="flex h-9 items-center justify-center rounded-md text-xs font-medium text-white"
              style={{
                width: `${100 - index * 14}%`,
                backgroundColor: FUNNEL_COLORS[index],
              }}
            >
              {stage.value}
            </div>
            <div className="min-w-0">
              <p className="truncate text-[11px] font-medium text-white">{stage.label}</p>
              <p className="text-[10px] text-white/40">{stage.percent}</p>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

function TopSources() {
  return (
    <div className="rounded-xl border border-white/10 bg-[#121212] p-4 sm:p-5">
      <p className="text-sm font-semibold text-white">Top Sources</p>
      <div className="mt-3">
        <div className="flex items-center justify-between border-b border-white/10 pb-2 text-[10px] font-medium uppercase tracking-wide text-white/40">
          <span>Source</span>
          <span className="flex gap-6">
            <span>Revenue</span>
            <span>Change</span>
          </span>
        </div>
        <ul className="divide-y divide-white/5">
          {TOP_SOURCES.map((source) => (
            <li key={source.label} className="flex items-center justify-between gap-2 py-2.5">
              <span className="flex min-w-0 items-center gap-2">
                <HugeiconsIcon icon={source.icon} className="size-3.5 shrink-0 text-[#FF5C00]" strokeWidth={2} />
                <span className="truncate text-xs text-white/80">{source.label}</span>
              </span>
              <span className="flex shrink-0 items-center gap-3 text-xs">
                <span className="font-medium text-white">{source.revenue}</span>
                <span className="w-12 text-right font-medium text-emerald-400">{source.change}</span>
              </span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}

function TopProducts() {
  return (
    <div className="rounded-xl border border-white/10 bg-[#121212] p-4 sm:p-5">
      <p className="text-sm font-semibold text-white">Top Products</p>
      <div className="mt-3">
        <div className="flex items-center justify-between border-b border-white/10 pb-2 text-[10px] font-medium uppercase tracking-wide text-white/40">
          <span>Product</span>
          <span>Revenue</span>
        </div>
        <ul className="divide-y divide-white/5">
          {TOP_PRODUCTS.map((product) => (
            <li key={product.label} className="flex items-center justify-between gap-2 py-2.5">
              <span className="flex min-w-0 items-center gap-2">
                <span
                  className="size-6 shrink-0 rounded-md"
                  style={{ backgroundColor: product.thumb }}
                />
                <span className="truncate text-xs text-white/80">{product.label}</span>
              </span>
              <span className="shrink-0 text-xs font-medium text-white">{product.revenue}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}

function AnalyticsWindow() {
  return (
    <div className="overflow-hidden rounded-2xl border border-[#FF5C00]/25 bg-[#0a0a0a] shadow-[0_0_80px_rgba(0,0,0,0.8),0_0_40px_rgba(255,92,0,0.15)]">
      {/* Top bar */}
      <div className="flex items-center justify-end border-b border-white/10 px-4 py-3 sm:px-5">
        <div className="flex items-center gap-2 rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-medium text-white/80">
          <HugeiconsIcon icon={Calendar01Icon} className="size-3.5 text-white/50" strokeWidth={2} />
          <span>May 1 - May 31</span>
          <HugeiconsIcon icon={ChevronDownIcon} className="size-3.5 text-white/50" strokeWidth={2} />
        </div>
      </div>

      <div className="space-y-4 p-4 sm:p-5">
        <StatCards />
        <RevenueChart />

        {/* Bottom 3-column */}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          <FunnelChart />
          <TopSources />
          <TopProducts />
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
        <filter id="analytics-arc-glow" x="-20%" y="-200%" width="140%" height="500%">
          <feGaussianBlur stdDeviation="16" result="blur" />
        </filter>
      </defs>
      <path
        d="M-50 500 C 300 300, 550 260, 850 260 C 1150 260, 1400 350, 1700 500"
        stroke="#FF5C00"
        strokeWidth="36"
        fill="none"
        filter="url(#analytics-arc-glow)"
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

export function AnalyticsSection() {
  return (
    <section
      id="analytics"
      aria-labelledby="analytics-heading"
      className="relative isolate overflow-hidden bg-black px-5 py-16 sm:px-8 lg:px-12 lg:py-24"
    >
      <h2 id="analytics-heading" className="sr-only">
        Powerful analytics
      </h2>
      <BackgroundArcs />

      <div className="relative mx-auto max-w-[1440px]">
        <div className="grid items-center gap-12 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:gap-16">
          {/* Text column */}
          <div className="max-w-xl">
            <p className="text-xs font-semibold uppercase tracking-[0.2em] text-[#FF5C00]">
              Know What Converts
            </p>
            <h3 className="mt-3 text-3xl font-semibold tracking-tight text-white sm:text-4xl lg:text-5xl">
              Powerful Analytics
            </h3>
            <p className="mt-4 text-base text-pretty text-white/60 sm:text-lg">
              Understand your storefront and improve performance with clear, actionable insights.
            </p>

            <ul className="mt-8 space-y-4">
              {FEATURES.map((feature) => (
                <li key={feature.label} className="flex items-center gap-3.5">
                  <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-white/5 text-[#FF5C00]">
                    <HugeiconsIcon icon={feature.icon} className="size-5" strokeWidth={2} />
                  </span>
                  <span className="text-sm font-medium text-white">{feature.label}</span>
                </li>
              ))}
            </ul>

            <Link
              href="#"
              className="mt-8 inline-flex items-center gap-2 rounded-lg bg-[#FF5C00] px-6 py-3 text-sm font-semibold text-white transition-colors hover:bg-[#FF6A1A]"
            >
              Explore Analytics
            </Link>
          </div>

          {/* Dashboard mockup */}
          <div className="min-w-0">
            <AnalyticsWindow />
          </div>
        </div>
      </div>
    </section>
  )
}
