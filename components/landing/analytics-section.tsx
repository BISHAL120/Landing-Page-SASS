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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"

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
  rawThis: number[]
  rawLast: number[]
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
    value: "৳24,560",
    change: "8.4%",
    changeColor: "text-emerald-400",
    data: makeData(
      [14, 24, 32, 37, 37, 33, 28, 22, 18, 18, 23, 31, 41, 51, 60, 64, 64, 61, 55, 49, 45, 46, 50, 58, 68, 79, 87, 91, 91, 88, 82],
      [24, 27, 26, 23, 18, 14, 11, 13, 17, 25, 33, 41, 47, 50, 49, 46, 41, 37, 35, 36, 41, 48, 57, 65, 71, 73, 72, 69, 64, 60, 58],
    ),
    rawThis: [14, 24, 32, 37, 37, 33, 28, 22, 18, 18, 23, 31, 41, 51, 60, 64, 64, 61, 55, 49, 45, 46, 50, 58, 68, 79, 87, 91, 91, 88, 82],
    rawLast: [24, 27, 26, 23, 18, 14, 11, 13, 17, 25, 33, 41, 47, 50, 49, 46, 41, 37, 35, 36, 41, 48, 57, 65, 71, 73, 72, 69, 64, 60, 58],
    unit: "৳",
  },
  {
    key: "orders",
    label: "Orders",
    value: "432",
    change: "4.7%",
    changeColor: "text-emerald-400",
    data: makeData(
      [26, 35, 42, 45, 45, 42, 37, 32, 28, 28, 32, 39, 48, 56, 63, 67, 67, 64, 58, 53, 50, 50, 53, 60, 69, 78, 85, 89, 89, 85, 80],
      [32, 34, 34, 30, 26, 22, 21, 21, 25, 31, 38, 45, 50, 52, 51, 48, 44, 40, 38, 39, 43, 49, 56, 63, 67, 70, 69, 66, 61, 58, 56],
    ),
    rawThis: [26, 35, 42, 45, 45, 42, 37, 32, 28, 28, 32, 39, 48, 56, 63, 67, 67, 64, 58, 53, 50, 50, 53, 60, 69, 78, 85, 89, 89, 85, 80],
    rawLast: [32, 34, 34, 30, 26, 22, 21, 21, 25, 31, 38, 45, 50, 52, 51, 48, 44, 40, 38, 39, 43, 49, 56, 63, 67, 70, 69, 66, 61, 58, 56],
    unit: "",
  },
  {
    key: "averageOrder",
    label: "Average Order",
    value: "৳56.85",
    change: "6.1%",
    changeColor: "text-emerald-400",
    data: makeData(
      [30, 37, 42, 45, 45, 43, 40, 36, 34, 34, 37, 43, 49, 56, 61, 64, 64, 62, 59, 55, 53, 54, 57, 62, 68, 75, 80, 83, 83, 81, 78],
      [33, 35, 35, 33, 30, 28, 27, 28, 31, 36, 41, 46, 50, 52, 52, 50, 47, 45, 44, 45, 48, 53, 58, 63, 67, 69, 69, 67, 64, 62, 61],
    ),
    rawThis: [30, 37, 42, 45, 45, 43, 40, 36, 34, 34, 37, 43, 49, 56, 61, 64, 64, 62, 59, 55, 53, 54, 57, 62, 68, 75, 80, 83, 83, 81, 78],
    rawLast: [33, 35, 35, 33, 30, 28, 27, 28, 31, 36, 41, 46, 50, 52, 52, 50, 47, 45, 44, 45, 48, 53, 58, 63, 67, 69, 69, 67, 64, 62, 61],
    unit: "৳",
  },
  {
    key: "conversion",
    label: "Conversion Rate",
    value: "3.24%",
    change: "0.8%",
    changeColor: "text-emerald-400",
    data: makeData(
      [40, 45, 48, 50, 51, 49, 47, 44, 43, 43, 45, 49, 54, 58, 62, 64, 64, 63, 60, 58, 57, 57, 59, 63, 67, 72, 76, 78, 78, 76, 74],
      [42, 43, 43, 41, 39, 37, 36, 37, 39, 42, 46, 50, 53, 54, 54, 52, 50, 48, 47, 48, 50, 53, 57, 61, 64, 65, 65, 63, 61, 59, 58],
    ),
    rawThis: [40, 45, 48, 50, 51, 49, 47, 44, 43, 43, 45, 49, 54, 58, 62, 64, 64, 63, 60, 58, 57, 57, 59, 63, 67, 72, 76, 78, 78, 76, 74],
    rawLast: [42, 43, 43, 41, 39, 37, 36, 37, 39, 42, 46, 50, 53, 54, 54, 52, 50, 48, 47, 48, 50, 53, 57, 61, 64, 65, 65, 63, 61, 59, 58],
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
  { label: "Direct", revenue: "৳8,542", change: "+9.6%", icon: GlobeIcon },
  { label: "Organic Search", revenue: "৳6,230", change: "+8.1%", icon: Search01Icon },
  { label: "Paid Search", revenue: "৳4,210", change: "+6.3%", icon: DollarSignIcon },
  { label: "Social Media", revenue: "৳2,310", change: "+3.7%", icon: Chat01Icon },
  { label: "Email", revenue: "৳1,268", change: "+5.4%", icon: Mail01Icon },
]

const TOP_PRODUCTS = [
  { label: "Sonic One Headphones", revenue: "৳12,460", thumb: "#FF5C00" },
  { label: "Travel Backpack", revenue: "৳4,230", thumb: "#4A7DFF" },
  { label: "Wireless Charger", revenue: "৳3,120", thumb: "#2EC4B6" },
  { label: "Audio Cable", revenue: "৳2,790", thumb: "#9B5DE5" },
  { label: "Glow Light", revenue: "৳1,960", thumb: "#F5A524" },
]

function MiniChart({
  data,
  id,
}: {
  data: { date: string; thisPeriod: number; lastPeriod: number }[]
  id: string
}) {
  // "Area Chart - Gradient" pattern: single gradient-filled area
  const config = {
    thisPeriod: { label: "This Period", color: "#FF5C00" },
  } satisfies ChartConfig

  return (
    <div className="relative">
      <ChartContainer
        config={config}
        className="h-10 w-full"
        initialDimension={{ width: 300, height: 40 }}
      >
        <AreaChart accessibilityLayer data={data} margin={{ top: 2, right: 2, bottom: 0, left: 2 }}>
          <defs>
            <linearGradient id={`mini-fill-${id}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="5%" stopColor="var(--color-thisPeriod)" stopOpacity={0.4} />
              <stop offset="95%" stopColor="var(--color-thisPeriod)" stopOpacity={0} />
            </linearGradient>
          </defs>
          <XAxis dataKey="date" hide />
          <ChartTooltip
            cursor={false}
            content={<ChartTooltipContent indicator="dot" hideLabel />}
          />
          <Area
            dataKey="thisPeriod"
            type="natural"
            stroke="var(--color-thisPeriod)"
            strokeWidth={2}
            fill={`url(#mini-fill-${id})`}
            fillOpacity={1}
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
        "group flex w-full flex-col rounded-xl border bg-[#121212] p-3.5 text-left transition-all focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FF5C00] sm:p-4",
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

      {/* Full-width mini chart. It plots this period only, so it carries no
          "last period" legend that could not be read off the line. */}
      <div className="mt-3">
        <MiniChart data={metric.data} id={`${metric.key}-${index}`} />
      </div>
    </button>
  )
}

function MainChart({ metric, id }: { metric: MetricData; id: string }) {
  const [timeRange, setTimeRange] = React.useState("30d")

  // "Area Chart - Interactive" pattern: gradient area + time-range filter
  const config = {
    thisPeriod: { label: "This Period", color: "#FF5C00" },
    lastPeriod: { label: "Last Period", color: "#8A8A8A" },
  } satisfies ChartConfig

  // One unique day label per plotted point. The old mapping reused the five
  // DATES buckets across 31 points, so the axis printed "May 1" three times in
  // a row.
  const filteredData = React.useMemo(() => {
    const daysToKeep = timeRange === "7d" ? 7 : timeRange === "30d" ? 30 : 31
    const start = metric.rawThis.length - daysToKeep
    return metric.rawThis
      .slice(-daysToKeep)
      .map((thisValue, i) => ({
        date: `May ${start + i + 1}`,
        thisPeriod: thisValue,
        lastPeriod: metric.rawLast[metric.rawLast.length - daysToKeep + i],
      }))
  }, [metric, timeRange])

  const ticks = React.useMemo(() => {
    const count = filteredData.length
    if (count === 0) return []
    const step = Math.max(1, Math.ceil(count / 5))
    const values: string[] = []
    for (let index = 0; index < count; index += step) {
      values.push(filteredData[index]!.date)
    }
    const last = filteredData[count - 1]!.date
    if (values[values.length - 1] !== last) values.push(last)
    return values
  }, [filteredData])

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
        <Select value={timeRange} onValueChange={setTimeRange}>
          <SelectTrigger
            className="hidden w-[160px] rounded-lg sm:flex text-white"
            aria-label="Select a time range"
          >
            <SelectValue placeholder="Last 30 days" />
          </SelectTrigger>
          <SelectContent className="rounded-xl">
            <SelectItem value="7d" className="rounded-lg">
              Last 7 days
            </SelectItem>
            <SelectItem value="30d" className="rounded-lg">
              Last 30 days
            </SelectItem>
            <SelectItem value="all" className="rounded-lg">
              All time
            </SelectItem>
          </SelectContent>
        </Select>
      </div>

      <ChartContainer
        config={config}
        className="mt-4 h-44 w-full"
        initialDimension={{ width: 560, height: 176 }}
      >
        <AreaChart accessibilityLayer data={filteredData} margin={{ top: 5, right: 14, bottom: 0, left: 14 }}>
          <defs>
            <linearGradient id={`main-fill-${id}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="5%" stopColor="var(--color-thisPeriod)" stopOpacity={0.35} />
              <stop offset="95%" stopColor="var(--color-thisPeriod)" stopOpacity={0} />
            </linearGradient>
          </defs>
          <CartesianGrid vertical={false} stroke="rgba(255,255,255,0.06)" />
          <XAxis
            dataKey="date"
            tickLine={false}
            axisLine={false}
            tickMargin={8}
            tick={{ fontSize: 10, fill: "rgba(255,255,255,0.55)" }}
            ticks={ticks}
            interval={0}
            padding={{ left: 10, right: 10 }}
          />
          <ChartTooltip
            cursor={false}
            content={<ChartTooltipContent indicator="dot" hideLabel />}
          />
          <Area
            dataKey="lastPeriod"
            type="natural"
            stroke="var(--color-lastPeriod)"
            strokeDasharray="6 5"
            strokeWidth={2}
            fill="none"
          />
          <Area
            dataKey="thisPeriod"
            type="natural"
            stroke="var(--color-thisPeriod)"
            strokeWidth={2.5}
            fill={`url(#main-fill-${id})`}
          />
          <ChartLegend
            verticalAlign="top"
            align="right"
            content={
              <ChartLegendContent className="gap-4 text-[11px] text-white/65" />
            }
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
        <div className="flex items-center justify-between border-b border-white/10 pb-2 text-[10px] font-medium uppercase tracking-wide text-white/55">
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
        <div className="flex items-center justify-between border-b border-white/10 pb-2 text-[10px] font-medium uppercase tracking-wide text-white/55">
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
      className="pointer-events-none absolute left-1/2 top-1/2 -z-10 h-85 w-screen -translate-x-1/2 -translate-y-1/2 sm:h-100 lg:h-150"
    >
      <defs>
        <linearGradient id="arc-glow" x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stopColor="#ffae00" stopOpacity="0" />
          <stop offset="30%" stopColor="#ffae00" stopOpacity="0.45" />
          <stop offset="50%" stopColor="#ffc24d" stopOpacity="1" />
          <stop offset="70%" stopColor="#ffae00" stopOpacity="0.45" />
          <stop offset="100%" stopColor="#ffae00" stopOpacity="0" />
        </linearGradient>
        <filter id="analytics-arc-glow" x="-20%" y="-200%" width="140%" height="500%">
          <feGaussianBlur stdDeviation="16" result="blur" />
        </filter>
        <filter id="analytics-arc-glow-soft" x="-20%" y="-200%" width="140%" height="500%">
          <feGaussianBlur stdDeviation="5" result="blur" />
        </filter>
      </defs>
      {/* <path
        d="M-50 500 C 300 300, 550 260, 850 260"
        stroke="#FF5C00"
        strokeWidth="10"
        fill="none"
        filter="url(#analytics-arc-glow)"
        opacity="0.95"
      /> */}
      <path
        d="M-50 540 C 320 150, 1280 150, 1650 540"
        stroke="url(#arc-glow)"
        strokeWidth="4"
        fill="none"
        strokeLinecap="round"
        filter="url(#analytics-arc-glow-soft)"
        opacity="0.4"
      />
      <path
        d="M-50 540 C 320 150, 1280 150, 1650 540"
        stroke="url(#arc-glow)"
        strokeWidth=".5"
        fill="none"
        opacity="0.45"
      />
      <path
        d="M-50 550 C 320 240, 1280 240, 1650 550"
        stroke="url(#arc-glow)"
        strokeWidth="5"
        fill="none"
        strokeLinecap="round"
        filter="url(#analytics-arc-glow-soft)"
        opacity="0.5"
      />
      <path
        d="M-50 550 C 320 240, 1280 240, 1650 550"
        stroke="url(#arc-glow)"
        strokeWidth="1"
        fill="none"
        strokeLinecap="round"
        opacity="0.65"
      />
      <path
        d="M-50 560 C 320 330, 1280 330, 1650 560"
        stroke="url(#arc-glow)"
        strokeWidth="14"
        fill="none"
        strokeLinecap="round"
        filter="url(#analytics-arc-glow)"
        opacity="0.8"
      />
      <path
        d="M-50 560 C 320 330, 1280 330, 1650 560"
        stroke="url(#arc-glow)"
        strokeWidth="1.5"
        fill="none"
        strokeLinecap="round"
      />
      <path
        d="M-50 580 C 320 420, 1280 420, 1650 580"
        stroke="url(#arc-glow)"
        strokeWidth="5"
        fill="none"
        strokeLinecap="round"
        filter="url(#analytics-arc-glow-soft)"
        opacity="0.5"
      />
      <path
        d="M-50 580 C 320 420, 1280 420, 1650 580"
        stroke="url(#arc-glow)"
        strokeWidth=".5"
        fill="none"
        opacity="0.45"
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
      <BackgroundArcs />

      <div className="relative mx-auto max-w-360">
        {/* 1/3 text + 2/3 dashboard on large screens */}
        <div className="grid items-start gap-12 lg:grid-cols-3 lg:gap-16">
          {/* Text column - 1/3 */}
          <div className="max-w-xl lg:max-w-none">
            <p className="text-xs font-semibold uppercase tracking-[0.2em] text-[#FF5C00]">
              Know What Converts
            </p>
            <h2
              id="analytics-heading"
              className="mt-3 text-3xl font-semibold tracking-tight text-white sm:text-4xl lg:text-5xl"
            >
              Powerful Analytics
            </h2>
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

            {/* Analytics is plan-gated, so pricing is the useful destination
                until the in-app analytics views exist. */}
            <Link
              href="/#pricing"
              className="mt-8 inline-flex items-center gap-2 rounded-lg bg-[#FF5C00] px-6 py-3 text-sm font-semibold text-white transition-colors hover:bg-[#FF6A1A] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FF5C00]"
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
