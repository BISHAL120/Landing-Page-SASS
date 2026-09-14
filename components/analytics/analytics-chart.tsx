"use client"

import { Area, AreaChart, CartesianGrid, XAxis } from "recharts"

import {
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart"

/**
 * Daily traffic for one store, or for the workspace.
 *
 * Views and visitors share an axis because they are the same unit and reading
 * them against each other is the point - a spike in views with flat visitors is
 * a different story from both rising together. Every day in the range is plotted,
 * including empty ones, so a quiet week shows as a dip rather than being closed up.
 */

const config = {
  pageViews: { label: "Page views", color: "#FF5C00" },
  visitors: { label: "Visitors", color: "#8A8A8A" },
} satisfies ChartConfig

export function AnalyticsTrafficChart({
  days,
}: {
  days: { day: string; pageViews: number; visitors: number }[]
}) {
  return (
    <ChartContainer
      config={config}
      className="h-64 w-full"
      initialDimension={{ width: 720, height: 256 }}
    >
      <AreaChart
        accessibilityLayer
        data={days}
        margin={{ top: 8, right: 8, bottom: 0, left: 8 }}
      >
        <defs>
          <linearGradient id="analytics-views-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="5%" stopColor="var(--color-pageViews)" stopOpacity={0.35} />
            <stop offset="95%" stopColor="var(--color-pageViews)" stopOpacity={0} />
          </linearGradient>
        </defs>
        <CartesianGrid vertical={false} stroke="rgba(255,255,255,0.06)" />
        <XAxis
          dataKey="day"
          tickLine={false}
          axisLine={false}
          tickMargin={8}
          minTickGap={28}
          tick={{ fontSize: 10, fill: "rgba(255,255,255,0.4)" }}
        />
        <ChartTooltip
          cursor={false}
          content={<ChartTooltipContent indicator="dot" />}
        />
        <Area
          dataKey="visitors"
          type="monotone"
          stroke="var(--color-visitors)"
          strokeWidth={2}
          fill="none"
        />
        <Area
          dataKey="pageViews"
          type="monotone"
          stroke="var(--color-pageViews)"
          strokeWidth={2.5}
          fill="url(#analytics-views-fill)"
        />
        <ChartLegend
          verticalAlign="top"
          align="right"
          content={<ChartLegendContent className="gap-4" />}
        />
      </AreaChart>
    </ChartContainer>
  )
}
