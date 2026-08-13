import Image from "next/image"

import { cn } from "@/lib/utils"

export interface StatItem {
  value: string
  label: string
}

export interface MerchantAvatar {
  src: string
  width?: number
  height?: number
}

export interface StatsSectionProps {
  heading?: string
  rating?: string
  avatars?: readonly MerchantAvatar[]
  stats?: readonly StatItem[]
  className?: string
}

const DEFAULT_AVATARS: readonly MerchantAvatar[] = [
  { src: "/images/merchants/merchant-01.svg" },
  { src: "/images/merchants/merchant-02.svg" },
  { src: "/images/merchants/merchant-03.svg" },
  { src: "/images/merchants/merchant-04.svg" },
]

const DEFAULT_STATS: readonly StatItem[] = [
  { value: "$48M+", label: "Revenue generated" },
  { value: "150K+", label: "Stores launched" },
  { value: "98%", label: "Customer satisfaction" },
]

function Star() {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className="size-4" aria-hidden="true">
      <path d="m12 2.4 2.87 5.82 6.42.93-4.65 4.53 1.1 6.4L12 17.06l-5.74 3.02 1.1-6.4-4.65-4.53 6.42-.93L12 2.4Z" />
    </svg>
  )
}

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
  heading = "Platform results",
  rating = "4.9/5 from 3,200+ merchants",
  avatars = DEFAULT_AVATARS,
  stats = DEFAULT_STATS,
  className,
}: StatsSectionProps) {
  return (
    <section
      aria-labelledby="platform-results-heading"
      className={cn("bg-[#030303] px-5 py-8 sm:px-8 sm:py-10 lg:px-12 lg:py-12", className)}
    >
      <h2 id="platform-results-heading" className="sr-only">
        {heading}
      </h2>

      <div className="relative mx-auto grid max-w-[1450px] overflow-hidden rounded-3xl border border-[rgba(184,120,83,0.72)] bg-[linear-gradient(135deg,#151412_0%,#0B0B0B_48%,#11100F_100%)] shadow-[0_24px_80px_rgba(0,0,0,0.55),0_0_32px_rgba(255,92,0,0.08)] sm:grid-cols-2 lg:h-[100px] lg:grid-cols-[2fr_1fr_1fr_1fr] lg:rounded-[28px]">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-24 -right-20 h-44 w-96 rounded-full bg-[#FF5C00]/15 blur-[80px]"
        />

        <div className="relative z-10 flex min-w-0 flex-col justify-center gap-3 px-5 py-4 sm:px-6 lg:flex-row lg:items-center lg:gap-4 lg:px-8 lg:py-3">
          <div className="flex shrink-0 -space-x-2.5">
            {avatars.slice(0, 4).map((avatar, index) => (
              <Image
                key={`${avatar.src}-${index}`}
                src={avatar.src}
                alt=""
                width={avatar.width ?? 64}
                height={avatar.height ?? 64}
                sizes="(min-width: 1024px) 40px, 32px"
                className={cn(
                  "size-9 rounded-full border border-white/30 object-cover ring-2 ring-[#0D0D0D] lg:size-10",
                  index === 3 && "border-[#FF5C00]/65",
                )}
              />
            ))}
          </div>

          <div className="min-w-0">
            <div aria-hidden="true" className="flex gap-1 text-[#FF5C00]">
              {Array.from({ length: 5 }, (_, index) => (
                <Star key={index} />
              ))}
            </div>
            <p className="mt-1.5 text-sm font-medium leading-5 text-white/75">
              {rating}
            </p>
          </div>
        </div>

        {stats.slice(0, 3).map((stat, index) => (
          <Metric key={stat.label} {...stat} index={index} />
        ))}
      </div>
    </section>
  )
}
