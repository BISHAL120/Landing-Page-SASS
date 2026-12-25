import { cn } from "@/lib/utils"

export interface StatItem {
  value: string
  label: string
}

export interface AudienceCopy {
  title: string
  description: string
}

export interface StatsSectionProps {
  heading?: string
  audience?: AudienceCopy
  stats?: readonly StatItem[]
  className?: string
}

const DEFAULT_AUDIENCE: AudienceCopy = {
  title: "Built for Bangladeshi sellers",
  description: "Local payments and one-product storefronts.",
}

const DEFAULT_STATS: readonly StatItem[] = [
  { value: "1 product", label: "One focused storefront" },
  { value: "bKash · Nagad", label: "Local payments built in" },
  { value: "Your domain", label: "Custom domain on Premium" },
]

function Metric({ value, label, index }: StatItem & { index: number }) {
  return (
    <dl
      className={cn(
        "relative z-10 flex min-w-0 flex-col justify-center border-white/10 px-5 py-4 sm:px-6 lg:border-l lg:border-t-0 lg:py-3",
        index === 0 && "border-t sm:border-l sm:border-t-0",
        index === 1 && "border-t sm:border-l-0 lg:border-l lg:border-t-0",
        index === 2 && "border-t sm:border-l lg:border-t-0",
      )}
    >
      <dd className="whitespace-nowrap text-3xl font-semibold leading-none tracking-[-0.035em] text-[#FF5C00] sm:text-4xl">
        {value}
      </dd>
      <dt className="mt-1.5 text-sm font-medium leading-5 text-white/75">
        {label}
      </dt>
    </dl>
  )
}

export function StatsSection({
  heading = "What Bikry gives you",
  audience = DEFAULT_AUDIENCE,
  stats = DEFAULT_STATS,
  className,
}: StatsSectionProps) {
  return (
    <section
      aria-labelledby="what-bikry-gives-you-heading"
      className={cn("bg-[#030303] px-5 py-8 sm:px-8 sm:py-10 lg:px-12 lg:py-12", className)}
    >
      <h2 id="what-bikry-gives-you-heading" className="sr-only">
        {heading}
      </h2>

      <div className="relative mx-auto grid max-w-[1450px] overflow-hidden rounded-3xl border border-[rgba(184,120,83,0.72)] bg-[linear-gradient(135deg,#151412_0%,#0B0B0B_48%,#11100F_100%)] shadow-[0_24px_80px_rgba(0,0,0,0.55),0_0_32px_rgba(255,92,0,0.08)] sm:grid-cols-2 lg:h-[100px] lg:grid-cols-[2fr_1fr_1fr_1fr] lg:rounded-[28px]">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-24 -right-20 h-44 w-96 rounded-full bg-[#FF5C00]/15 blur-[80px]"
        />

        <div className="relative z-10 flex min-w-0 flex-col justify-center gap-2 px-5 py-4 sm:px-6 lg:px-8 lg:py-3">
          <div className="flex items-center gap-2.5">
            <span
              aria-hidden="true"
              className="size-2.5 shrink-0 rounded-full bg-[#FF5C00] shadow-[0_0_12px_rgba(255,92,0,0.65)]"
            />
            <p className="min-w-0 text-base font-semibold leading-5 tracking-tight text-white">
              {audience.title}
            </p>
          </div>
          <p className="text-sm font-medium leading-5 text-white/75">
            {audience.description}
          </p>
        </div>

        {stats.slice(0, 3).map((stat, index) => (
          <Metric key={stat.label} {...stat} index={index} />
        ))}
      </div>
    </section>
  )
}
