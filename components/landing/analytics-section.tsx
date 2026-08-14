"use client"

import * as React from "react"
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
import {
  Area,
  AreaChart,
  CartesianGrid,
  XAxis,
  YAxis,
} from "recharts"

import { cn } from "@/lib/utils"
import {
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart"

const FEATURES = [
  { label: "Sales & revenue", icon: BarChartIcon },
  { label: "Traffic sources", icon: UserIcon },
  { label: "Conversion funnel", icon: FunnelIcon },
  { label: "Top products", icon: ShoppingBag01Icon },
]

type MetricKey = "revenue" | "orders" | "averageOrder" | "conversion"

interface MetricData {
  key: MetricKey
  label: string
  value: string
  change: string
  changeColor: string
  data: { date: string; thisPeriod: number; lastPeriod: number }[]
  unit: string
}

const DATES = ["May 1", "May 8", "May 15", "May 22", "May 31"]

function makeData(
  thisPoints: number[],
  lastPoints: number[],
): { date: string; thisPeriod: number; lastPeriod: number }[] {
  const perBucket = Math.floor(thisPoints.length / DATES.length)
  return DATES.map((date, i) => {
    const sliceThis = thisPoints.slice(i * perBucket, (i + 1) * perBucket)
    const sliceLast = lastPoints.slice(i * perBucket, (i + 1) * perBucket)
    const avg = (arr: number[]) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0)
    return { date, thisPeriod: Math.round(avg(sliceThis)), lastPeriod: Math.round(avg(sliceLast)) }
  })
}

const METRICS: MetricData[] = [
  {
    key: "revenue",
    label: "Revenue",
    value: "$24,560",
    change: "8.4%",
    changeColor: "text-emerald-400",
    data: makeData(
      [12, 15, 14, 22, 28, 26, 34, 33, 30, 38, 36, 44, 42, 40, 48, 46, 52, 50, 58, 56, 62, 60, 68, 66, 74, 80, 78, 84, 90, 88, 96],
      [10, 12, 11, 18, 20, 19, 26, 24, 22, 30, 28, 36, 34, 32, 38, 36, 42, 40, 46, 44, 50, 48, 54, 52, 58, 62, 60, 66, 70, 68, 74],
    ),
    unit: "$",
  },
  {
    key: "orders",
    label: "Orders",
    value: "432",
    change: "4.7%",
    changeColor: "text-emerald-400",
    data: makeData(
      [20, 24, 22, 30, 34, 32, 40, 38, 36, 44, 42, 50, 48, 46, 54, 52, 60, 58, 56, 64, 62, 70, 68, 74, 72, 80, 78, 84, 88, 86, 92],
      [16, 20, 18, 24, 28, 26, 32, 30, 28, 36, 34, 40, 38, 36, 42, 40, 46, 44, 42, 50, 48, 54, 52, 58, 56, 62, 60, 66, 70, 68, 72],
    ),
    unit: "",
  },
  {
    key: "averageOrder",
    label: "Average Order",
    value: "$56.85",
    change: "6.1%",
    changeColor: "text-emerald-400",
    data: makeData(
      [30, 28, 34, 32, 38, 36, 42, 40, 46, 44, 50, 48, 54, 52, 58, 56, 62, 60, 66, 64, 70, 68, 74, 72, 78, 76, 82, 80, 86, 84, 90],
      [26, 24, 28, 26, 32, 30, 36, 34, 40, 38, 44, 42, 48, 46, 52, 50, 56, 54, 60, 58, 64, 62, 68, 66, 72, 70, 76, 74, 80, 78, 84],
    ),
    unit: "$",
  },
  {
    key: "conversion",
    label: "Conversion Rate",
    value: "3.24%",
    change: "0.8%",
    changeColor: "text-emerald-400",
    data: makeData(
      [40, 42, 38, 44, 46, 43, 48, 50, 47, 52, 54, 51, 56, 58, 55, 60, 62, 59, 64, 66, 63, 68, 70, 67, 72, 74, 71, 76, 78, 75, 80],
      [36, 38, 34, 40, 42, 39, 44, 46, 43, 48, 50, 47, 52, 54, 51, 56, 58, 55, 60, 62, 59, 64, 66, 63, 68, 70, 67, 72, 74, 71, 76],
    ),
    unit: "%",
  },
]

const FUNNEL = [
  { label: "Sessions", value: 12842, percent: "100%", fill: "#FF5C00" },
  { label: "Product Views", value: 4392, percent: "34.2%", fill: "#FF7A1A" },
  { label: "Add to Cart", value: 1421, percent: "11.1%", fill: "#FF8F3F" },
  { label: "Checkout", value: 643, percent: "5.0%", fill: "#FFA366" },
  { label: "Purchases", value: 432, percent: "3.4%", fill: "#6B6B6B" },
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

function MiniChart({
  data,
  id,
}: {
  data: { date: string; thisPeriod: number; lastPeriod: number }[]
  id: string
}) {
  // "Area Chart - Gradient" pattern: single orange gradient-filled area
  const config = {
    visitors: { label: "Visitors", color: "#FF5C00" },
  } satisfies ChartConfig

  return (
    <div className="relative">
      <ChartContainer
        config={config}
        className="h-10 w-full"
        initialDimension={{ width: 300, height: 40 }}
      >
        <AreaChart data={data} margin={{ top: 2, right: 2, bottom: 0, left: 2 }}>
          <defs>
            <linearGradient id={`mini-fill-${id}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="5%" stopColor="#FF5C00" stopOpacity={0.4} />
              <stop offset="95%" stopColor="#FF5C00" stopOpacity={0} />
            </linearGradient>
          </defs>
          <XAxis dataKey="date" hide />
          <YAxis hide domain={[0, 100]} />
          <ChartTooltip
            cursor={{ stroke: "rgba(255,92,0,0.3)", strokeWidth: 1 }}
            content={<ChartTooltipContent indicator="dot" hideLabel />}
          />
          <Area
            dataKey="thisPeriod"
            type="natural"
            stroke="#FF5C00"
            strokeWidth={2}
            fill={`url(#mini-fill-${id})`}
            fillOpacity={1}
            isAnimationActive={false}
          />
        </AreaChart>
      </ChartContainer>
    </div>
  )
}

function StatCard({
  metric,
  selected,
  onSelect,
  index,
}: {
  metric: MetricData
  selected: boolean
  onSelect: () => void
  index: number
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      className={cn(
        "group flex w-full flex-col rounded-xl border bg-[#121212] p-3.5 text-left transition-all sm:p-4",
        selected
          ? "border-[#FF5C00] shadow-[0_0_24px_rgba(255,92,0,0.25)]"
          : "border-white/10 hover:border-white/25",
      )}
    >
      <p className="text-xs font-medium text-white/60">{metric.label}</p>
      <div className="mt-2 flex items-end justify-between gap-2">
        <p className="text-xl font-semibold tracking-tight text-white sm:text-2xl">{metric.value}</p>
        <p className={cn("flex items-center gap-1 text-[11px] font-medium", metric.changeColor)}>
          <HugeiconsIcon icon={ArrowUp01Icon} className="size-3" strokeWidth={2} />
          {metric.change}
        </p>
      </div>

      {/* Full-width mini chart */}
      <div className="mt-3">
        <MiniChart data={metric.data} id={`${metric.key}-${index}`} />
      </div>

      {/* Mini chart legend */}
      <div className="mt-2 flex items-center gap-4 text-[10px] text-white/50">
        <span className="flex items-center gap-1.5">
          <span className="size-1.5 rounded-full bg-[#FF5C00]" />
          This Period
        </span>
        <span className="flex items-center gap-1.5">
          <span className="size-1.5 rounded-full bg-white/30" />
          Last Period
        </span>
      </div>
    </button>
  )
}

function MainChart({ metric, id }: { metric: MetricData; id: string }) {
  const [range, setRange] = React.useState("30d")
  const ranges = [
    { label: "30D", value: "30d" },
    { label: "7D", value: "7d" },
    { label: "24H", value: "24h" },
  ] as const

  // "Area Chart - Interactive" pattern: gradient area + period filter + live value
  const config = {
    visitors: { label: "Visitors", color: "#FF5C00" },
    thisPeriod: { label: "This Period", color: "#FF5C00" },
    lastPeriod: { label: "Last Period", color: "#8A8A8A" },
  } satisfies ChartConfig

  return (
    <div className="rounded-xl border border-white/10 bg-[#121212] p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-sm font-semibold text-white">{metric.label}</p>
          <p className="mt-1 text-2xl font-semibold tracking-tight text-white">{metric.value}</p>
          <p className="mt-0.5 text-xs text-white/50">
            {metric.change} vs last period
          </p>
        </div>
        <div className="flex items-center gap-1 rounded-lg border border-white/10 bg-white/5 p-1">
          {ranges.map((r) => (
            <button
              key={r.value}
              type="button"
              onClick={() => setRange(r.value)}
              className={cn(
                "rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors",
                range === r.value ? "bg-[#FF5C00] text-white" : "text-white/60 hover:text-white",
              )}
            >
              {r.label}
            </button>
          ))}
        </div>
      </div>

      <ChartContainer
        config={config}
        className="mt-4 h-44 w-full"
        initialDimension={{ width: 560, height: 176 }}
      >
        <AreaChart data={metric.data} margin={{ top: 5, right: 5, bottom: 0, left: 5 }}>
          <defs>
            <linearGradient id={`main-fill-${id}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="5%" stopColor="#FF5C00" stopOpacity={0.35} />
              <stop offset="95%" stopColor="#FF5C00" stopOpacity={0} />
            </linearGradient>
          </defs>
          <CartesianGrid vertical={false} stroke="rgba(255,255,255,0.06)" />
          <XAxis
            dataKey="date"
            tickLine={false}
            axisLine={false}
            tickMargin={8}
            tick={{ fontSize: 10, fill: "rgba(255,255,255,0.4)" }}
          />
          <YAxis
            tickLine={false}
            axisLine={false}
            tickMargin={8}
            domain={[0, 100]}
            tick={{ fontSize: 10, fill: "rgba(255,255,255,0.4)" }}
          />
          <ChartTooltip
            cursor={{ stroke: "rgba(255,92,0,0.3)", strokeWidth: 1 }}
            content={
              <ChartTooltipContent
                indicator="line"
                className="w-40"
                formatter={(value, name) => (
                  <div className="flex w-full items-center justify-between gap-2">
                    <span className="text-white/60">{name}</span>
                    <span className="font-medium text-white">{value}</span>
                  </div>
                )}
              />
            }
          />
          <Area
            dataKey="lastPeriod"
            type="natural"
            stroke="#8A8A8A"
            strokeDasharray="6 5"
            strokeWidth={2}
            fill="none"
            isAnimationActive={false}
          />
          <Area
            dataKey="thisPeriod"
            type="natural"
            stroke="#FF5C00"
            strokeWidth={2.5}
            fill={`url(#main-fill-${id})`}
            isAnimationActive={false}
          />
          <ChartLegend
            verticalAlign="top"
            align="right"
            content={<ChartLegendContent className="gap-4" />}
          />
        </AreaChart>
      </ChartContainer>
    </div>
  )
}

function FunnelChart() {
  // Each layer is exactly 20% narrower than the one above:
  // Sessions 100% → Product Views 80% → Add to Cart 60% → Checkout 40% → Purchases 20%
  const layerWidths = [100, 80, 60, 40, 20]
  const W = 180
  const H = 200
  const bandH = H / FUNNEL.length

  return (
    <div className="rounded-xl border border-white/10 bg-[#121212] p-4 sm:p-5">
      <p className="text-sm font-semibold text-white">Conversion Funnel</p>

      <div className="mt-4 flex items-stretch gap-4">
        {/* Funnel shape - 5 trapezoid layers, each 20% narrower than the one above */}
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="h-44 w-28 shrink-0 sm:w-32"
          aria-hidden="true"
        >
          {FUNNEL.map((stage, i) => {
            const topW = (W * layerWidths[i]) / 100
            const botW = i < FUNNEL.length - 1 ? (W * layerWidths[i + 1]) / 100 : 0
            const y = i * bandH
            const xTop = (W - topW) / 2
            const xBot = (W - botW) / 2
            return (
              <path
                key={stage.label}
                d={`M ${xTop} ${y} L ${xTop + topW} ${y} L ${xBot + botW} ${y + bandH} L ${xBot} ${y + bandH} Z`}
                fill={stage.fill}
                stroke="#121212"
                strokeWidth="1.5"
              />
            )
          })}
        </svg>

        {/* Stage details aligned with each funnel layer */}
        <div className="flex min-w-0 flex-1 flex-col justify-between py-0.5">
          {FUNNEL.map((stage) => (
            <div key={stage.label} className="flex flex-col">
              <p className="text-[11px] font-medium leading-tight text-white">{stage.label}</p>
              <p className="text-[10px] leading-tight">
                <span className="font-semibold text-white">{stage.value.toLocaleString()}</span>{" "}
                <span className="text-[#FF5C00]">{stage.percent}</span>
              </p>
            </div>
          ))}
        </div>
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
                <span className="size-6 shrink-0 rounded-md" style={{ backgroundColor: product.thumb }} />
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
  const [activeMetric, setActiveMetric] = React.useState<MetricKey>("revenue")
  const activeMetricData = METRICS.find((m) => m.key === activeMetric) ?? METRICS[0]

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
        {/* Stat cards */}
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {METRICS.map((metric, index) => (
            <StatCard
              key={metric.key}
              metric={metric}
              selected={metric.key === activeMetric}
              onSelect={() => setActiveMetric(metric.key)}
              index={index}
            />
          ))}
        </div>

        <MainChart metric={activeMetricData} id={activeMetric} />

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
        {/* 1/3 text + 2/3 dashboard on large screens */}
        <div className="grid items-center gap-12 lg:grid-cols-3 lg:gap-16">
          {/* Text column - 1/3 */}
          <div className="max-w-xl lg:max-w-none">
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

          {/* Dashboard mockup - 2/3 */}
          <div className="min-w-0 lg:col-span-2">
            <AnalyticsWindow />
          </div>
        </div>
      </div>
    </section>
  )
}
