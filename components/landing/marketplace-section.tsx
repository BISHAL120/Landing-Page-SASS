"use client"

import * as React from "react"
import Image from "next/image"
import Link from "next/link"
import Autoplay from "embla-carousel-autoplay"
import { HugeiconsIcon } from "@hugeicons/react"
import { Add01Icon, StarIcon } from "@hugeicons/core-free-icons"

import { cn } from "@/lib/utils"
import {
  Carousel,
  CarouselContent,
  CarouselItem,
  CarouselNext,
  CarouselPrevious,
  type CarouselApi,
} from "@/components/ui/carousel"

type Badge = "Free" | "Premium"

const DEMO_IMG = (seed: string, w: number, h: number) =>
  `https://picsum.photos/seed/${seed}/${w}/${h}`

function Badge({ type }: { type: Badge }) {
  return (
    <span
      className={cn(
        "rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide",
        type === "Free"
          ? "border border-white/15 bg-white/5 text-white/70"
          : "border border-[#FF5C00]/40 bg-[#FF5C00]/15 text-[#FF5C00]",
      )}
    >
      {type}
    </span>
  )
}

function SectionCardShell({
  name,
  badge,
  children,
  className,
}: {
  name: string
  badge: Badge
  children: React.ReactNode
  className?: string
}) {
  return (
    <figure
      className={cn(
        "relative flex min-w-0 flex-col overflow-hidden rounded-2xl border border-[#FF5C00]/40 bg-[#111111] ",
        className,
      )}
    >
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 rounded-2xl ring-1 ring-inset ring-[#FF5C00]/10"
      />
      <div className="relative flex min-h-0 flex-1 flex-col">{children}</div>
      <figcaption className="relative flex items-center justify-between border-t border-[#FF5C00]/20 bg-[#0d0d0d] px-4 py-2.5">
        <span className="text-xs font-semibold text-white">{name}</span>
        <Badge type={badge} />
      </figcaption>
    </figure>
  )
}

function HeroSplitCard() {
  return (
    <SectionCardShell name="Hero Split" badge="Free" className="h-full">
      <div className="flex flex-1 flex-col gap-3 p-4">
        <div>
          <p className="text-[10px] font-semibold uppercase tracking-wide text-[#FF5C00]">
            Sonic One
          </p>
          <h3 className="mt-0.5 text-sm font-semibold text-white">
            Noise Cancelling Headphones
          </h3>
          <p className="mt-1 text-xs text-white/60">Immersive sound. All-day comfort.</p>
        </div>
        <div className="relative aspect-[16/9] w-full overflow-hidden rounded-lg">
          <Image
            src={DEMO_IMG("headphones", 640, 360)}
            alt=""
            fill
            sizes="(min-width: 1024px) 320px, 100vw"
            className="object-cover"
          />
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="rounded-md bg-[#FF5C00] px-3 py-1 text-[10px] font-semibold text-white">
            Shop Now
          </span>
          <span className="text-[10px] text-white/50">Free shipping • 30-day returns</span>
        </div>
      </div>
    </SectionCardShell>
  )
}

function ProductShowcaseCard() {
  return (
    <SectionCardShell name="Product Showcase" badge="Premium" className="h-full">
      <div className="flex flex-1 flex-col gap-3 p-4">
        <div>
          <h3 className="text-sm font-semibold text-white">Best Sellers</h3>
          <p className="mt-0.5 text-xs text-white/60">Our most loved products.</p>
        </div>
        <div className="relative aspect-[4/3] w-full overflow-hidden rounded-lg">
          <Image
            src={DEMO_IMG("bestseller", 480, 360)}
            alt=""
            fill
            sizes="(min-width: 1024px) 320px, 100vw"
            className="object-cover"
          />
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm font-semibold text-white">$199</span>
          <span className="rounded-md border border-[#FF5C00]/50 bg-[#FF5C00]/10 px-3 py-1 text-[10px] font-semibold text-[#FF5C00]">
            View Collection
          </span>
        </div>
      </div>
    </SectionCardShell>
  )
}

function GalleryCard() {
  return (
    <SectionCardShell name="Image Gallery" badge="Free" className="h-full">
      <div className="flex flex-1 flex-col gap-3 p-4">
        <div>
          <h3 className="text-sm font-semibold text-white">Crafted for every detail</h3>
          <p className="mt-0.5 text-xs text-white/60">Premium materials. Timeless design.</p>
        </div>
        <div className="relative flex-1 overflow-hidden rounded-lg">
          <Image
            src={DEMO_IMG("gallery", 480, 480)}
            alt=""
            fill
            sizes="(min-width: 1024px) 320px, 100vw"
            className="object-cover"
          />
        </div>
      </div>
    </SectionCardShell>
  )
}

const FAQ_ITEMS = [
  "What is the warranty period?",
  "Do you offer international shipping?",
  "Can I return or exchange a product?",
  "How long does delivery take?",
  "How can I track my order?",
]

function FaqCard() {
  return (
    <SectionCardShell name="FAQ Accordion" badge="Free" className="h-full">
      <div className="flex flex-1 flex-col gap-3 p-4">
        <div>
          <h3 className="text-sm font-semibold text-white">Frequently Asked Questions</h3>
          <p className="mt-0.5 text-xs text-white/60">Everything you need to know.</p>
        </div>
        <ul className="flex flex-1 flex-col justify-center gap-1.5">
          {FAQ_ITEMS.map((question) => (
            <li
              key={question}
              className="flex items-center justify-between rounded-md border border-white/10 bg-[#0d0d0d] px-2.5 py-1.5"
            >
              <span className="text-[11px] text-white/80">{question}</span>
              <HugeiconsIcon icon={Add01Icon} className="size-3 shrink-0 text-white/40" strokeWidth={2} />
            </li>
          ))}
        </ul>
      </div>
    </SectionCardShell>
  )
}

function ReviewCard() {
  return (
    <SectionCardShell name="Review Slider" badge="Premium" className="h-full">
      <div className="flex flex-1 flex-col gap-3 p-4">
        <div>
          <h3 className="text-sm font-semibold text-white">What our customers say</h3>
          <p className="mt-0.5 text-xs text-white/60">Real feedback from real people.</p>
        </div>
        <div className="flex flex-1 flex-col justify-center gap-2.5 rounded-lg border border-white/10 bg-[#0d0d0d] p-3">
          <div className="flex gap-0.5 text-[#FF5C00]">
            {Array.from({ length: 5 }, (_, index) => (
              <HugeiconsIcon key={index} icon={StarIcon} className="size-3" strokeWidth={2} />
            ))}
          </div>
          <p className="text-xs leading-5 text-white/80">
            &ldquo;Exceptional quality and fantastic customer service. Highly recommended!&rdquo;
          </p>
          <div className="flex items-center gap-2">
            <div className="relative size-6 overflow-hidden rounded-full">
              <Image
                src={DEMO_IMG("james", 96, 96)}
                alt=""
                fill
                sizes="24px"
                className="object-cover"
              />
            </div>
            <div>
              <p className="text-[11px] font-semibold text-white">James Carter</p>
              <p className="text-[10px] text-white/50">Verified Buyer</p>
            </div>
          </div>
        </div>
      </div>
    </SectionCardShell>
  )
}

const SECTION_CARDS = [
  { key: "hero", Card: HeroSplitCard },
  { key: "showcase", Card: ProductShowcaseCard },
  { key: "gallery", Card: GalleryCard },
  { key: "faq", Card: FaqCard },
  { key: "review", Card: ReviewCard },
] as const

function BackgroundArcs() {
  return (
    <svg
      aria-hidden
      viewBox="0 0 1600 800"
      preserveAspectRatio="none"
      className="pointer-events-none absolute left-1/2 top-1/2 -z-10 h-[56vw] w-screen -translate-x-1/2 -translate-y-1/2"
    >
      <defs>
        <filter id="marketplace-arc-glow" x="-20%" y="-100%" width="140%" height="300%">
          <feGaussianBlur stdDeviation="16" result="blur" />
        </filter>
      </defs>
      {/* soft glow underlay */}
      <path
        d="M -50 700 A 800 700 0 0 1 1650 900"
        stroke="#FF5C00"
        strokeWidth="40"
        fill="none"
        filter="url(#marketplace-arc-glow)"
        opacity="0.95"
      />
      {/* crisp line on top */}
      <path
        d="M -50 700 A 800 700 0 0 1 1650 900"
        stroke="#FF5C00"
        strokeWidth="1"
        fill="none"
        opacity="0.9"
      />
    </svg>
  )
}

function Intro() {
  return (
    <div>
      <p className="text-xs font-semibold uppercase tracking-[0.2em] text-[#FF5C00]">
        Built to Convert
      </p>
      <h2 className="mt-3 text-3xl font-semibold tracking-tight text-white sm:text-4xl lg:text-5xl">
        Design Marketplace
      </h2>
      <p className="mt-4 max-w-md text-base text-white/60">
        Choose polished sections and add them to your store in one click.
      </p>
      <Link
        href="#"
        className="mt-8 inline-flex items-center gap-2 rounded-lg bg-[#FF5C00] px-6 py-3 text-sm font-semibold text-white transition-colors hover:bg-[#FF6A1A]"
      >
        Browse All Sections
      </Link>
    </div>
  )
}

const CARD_TILTS = [
  "lg:rotate-[3deg] lg:translate-y-2",
  "lg:rotate-[-4deg] lg:-translate-y-3",
  "lg:rotate-[5deg] lg:translate-y-3",
  "lg:rotate-[-2deg] lg:translate-y-1",
  "lg:rotate-[4deg] lg:translate-y-1",
] as const

function CarouselShowcase() {
  const [api, setApi] = React.useState<CarouselApi>()
  const [inView, setInView] = React.useState<Set<number>>(new Set())
  const plugin = React.useMemo(
    () =>
      Autoplay({
        delay: (scrollSnaps) => scrollSnaps.map((_, index) => (index === 0 ? 0 : 3000)),
        stopOnInteraction: false,
        stopOnMouseEnter: true,
      }),
    [],
  )

  const updateInView = React.useCallback((carouselApi: CarouselApi | undefined) => {
    if (!carouselApi) return
    setInView(
      new Set(
        carouselApi.slidesInView().map((index) => index % SECTION_CARDS.length),
      ),
    )
  }, [])

  const handleApi = React.useCallback(
    (carouselApi: CarouselApi | undefined) => {
      setApi(carouselApi)
      updateInView(carouselApi)
    },
    [updateInView],
  )

  React.useEffect(() => {
    if (!api) return
    const onSelect = () => updateInView(api)
    api.on("select", onSelect)
    api.on("reInit", onSelect)
    api.on("scroll", onSelect)
    return () => {
      api.off("select", onSelect)
      api.off("reInit", onSelect)
      api.off("scroll", onSelect)
    }
  }, [api, updateInView])

  return (
    <Carousel
      setApi={handleApi}
      opts={{
        loop: true,
        dragFree: true,
        align: "center",
        slidesToScroll: 1,
        duration: 500,
      }}
      plugins={[plugin]}
      className="w-full"
    >
      <div className="flex items-center gap-4">
        <CarouselPrevious className="static shrink-0 rounded-full border-white/15 bg-[#1a1a1a] text-white hover:bg-[#242424]" />
        <CarouselContent>
          {SECTION_CARDS.map((item, index) => (
            <CarouselItem key={item.key} className="flex basis-1/2 xl:basis-1/3 2xl:basis-1/4 justify-center">
              <div
                className={cn(
                  "w-full max-w-[240px] transition-transform duration-500 ease-out",
                  CARD_TILTS[index],
                  inView.has(index) ? "scale-100" : "scale-0",
                )}
              >
                <item.Card />
              </div>
            </CarouselItem>
          ))}
        </CarouselContent>
        <CarouselNext className="static shrink-0 rounded-full border-white/15 bg-[#1a1a1a] text-white hover:bg-[#242424]" />
      </div>
    </Carousel>
  )
}

function CardGrid() {
  return (
    <div className="grid grid-cols-2 gap-4 sm:grid-cols-6 sm:gap-5">
      <div className="col-span-2 sm:col-span-3">
        <HeroSplitCard />
      </div>
      <div className="sm:col-span-3">
        <ProductShowcaseCard />
      </div>
      <div className="sm:col-span-2">
        <GalleryCard />
      </div>
      <div className="sm:col-span-2">
        <FaqCard />
      </div>
      <div className="sm:col-span-2">
        <ReviewCard />
      </div>
    </div>
  )
}

export function MarketplaceSection() {
  return (
    <section
      id="marketplace"
      aria-labelledby="marketplace-heading"
      className="relative isolate overflow-hidden bg-black px-5 py-16 sm:px-8 lg:px-12 lg:py-24"
    >
      <h2 id="marketplace-heading" className="sr-only">
        Design marketplace
      </h2>
      <BackgroundArcs />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -top-40 right-0 h-96 w-96 rounded-full bg-[#FF5C00]/10 blur-[120px]"
      />

      <div className="relative mx-auto max-w-[1440px]">
        <div className="lg:grid lg:grid-cols-[280px_1fr] lg:gap-12 xl:grid-cols-[320px_1fr]">
          <div className="mb-10 lg:mb-0 lg:self-center">
            <Intro />
          </div>
          <div className="hidden min-w-0 lg:flex lg:items-center">
            <CarouselShowcase />
          </div>
        </div>

        <div className="lg:hidden">
          <CardGrid />
        </div>
      </div>
    </section>
  )
}
