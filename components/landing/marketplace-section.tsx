"use client"

import * as React from "react"
import Image from "next/image"
import Link from "next/link"
import Autoplay from "embla-carousel-autoplay"

import { cn } from "@/lib/utils"
import {
  Carousel,
  CarouselContent,
  CarouselItem,
  CarouselNext,
  CarouselPrevious,
  type CarouselApi,
} from "@/components/ui/carousel"

function ResponsivePreviewImage({
  desktop,
  tablet,
  alt,
  desktopWidth,
  desktopHeight,
  tabletWidth,
  tabletHeight,
}: {
  desktop: string
  tablet?: string
  alt: string
  desktopWidth: number
  desktopHeight: number
  tabletWidth?: number
  tabletHeight?: number
}) {
  return (
    <figure className="relative w-full overflow-hidden rounded-2xl">
      <Image
        src={desktop}
        alt={alt}
        width={desktopWidth}
        height={desktopHeight}
        sizes="(min-width: 1024px) 240px, (min-width: 640px) 50vw, 100vw"
        className={cn(
          "h-auto w-full object-contain",
          tablet ? "hidden lg:block" : "block",
        )}
      />
      {tablet && tabletWidth && tabletHeight ? (
        <Image
          src={tablet}
          alt={alt}
          width={tabletWidth}
          height={tabletHeight}
          sizes="(min-width: 1024px) 240px, (min-width: 640px) 50vw, 100vw"
          className="block h-auto w-full object-contain lg:hidden"
        />
      ) : null}
    </figure>
  )
}

function HeroSplitCard() {
  return (
    <ResponsivePreviewImage
      desktop="/design/marketplace-section/desktop/01-hero-split.png"
      tablet="/design/marketplace-section/tablet/01-hero-split.png"
      alt="Hero Split section preview"
      desktopWidth={1024}
      desktopHeight={1536}
      tabletWidth={1302}
      tabletHeight={1208}
    />
  )
}

function ProductShowcaseCard() {
  return (
    <ResponsivePreviewImage
      desktop="/design/marketplace-section/desktop/02-product-showcase.png"
      tablet="/design/marketplace-section/tablet/02-product-showcase.png"
      alt="Product Showcase section preview"
      desktopWidth={1024}
      desktopHeight={1536}
      tabletWidth={1117}
      tabletHeight={1408}
    />
  )
}

function GalleryCard() {
  return (
    <ResponsivePreviewImage
      desktop="/design/marketplace-section/desktop/03-image-gallery.png"
      alt="Image Gallery section preview"
      desktopWidth={1024}
      desktopHeight={1536}
    />
  )
}

function FaqCard() {
  return (
    <ResponsivePreviewImage
      desktop="/design/marketplace-section/desktop/04-faq-accordion.png"
      alt="FAQ Accordion section preview"
      desktopWidth={1024}
      desktopHeight={1536}
    />
  )
}

function ReviewCard() {
  return (
    <ResponsivePreviewImage
      desktop="/design/marketplace-section/desktop/05-review-slider.png"
      alt="Review Slider section preview"
      desktopWidth={1024}
      desktopHeight={1536}
    />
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
      viewBox="0 0 100 800"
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
      <h2
        id="marketplace-heading"
        className="mt-3 text-3xl font-semibold tracking-tight text-white sm:text-4xl lg:text-5xl"
      >
        Design Marketplace
      </h2>
      <p className="mt-4 max-w-md text-base text-white/60">
        Choose polished sections and add them to your store in one click.
      </p>
      {/* The public catalogue is a later phase, so this stays on the landing
          page's marketplace section for now. */}
      <Link
        href="/#marketplace"
        className="mt-8 inline-flex items-center gap-2 rounded-lg bg-[#FF5C00] px-6 py-3 text-sm font-semibold text-white transition-colors hover:bg-[#FF6A1A] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FF5C00]"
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

/** Whether the visitor has asked their system to avoid motion. */
function prefersReducedMotion(): boolean {
  if (typeof window === "undefined") {
    return false
  }

  return window.matchMedia("(prefers-reduced-motion: reduce)").matches
}

function CarouselShowcase() {
  const [api, setApi] = React.useState<CarouselApi>()
  // Starts with every card considered in view, so the server-rendered markup
  // shows the catalogue instead of hiding it behind a transform that only
  // exists once JavaScript runs. The carousel's own state takes over as soon as
  // it reports which slides are actually visible, and off-screen cards shrink
  // then — where nobody can see them.
  const [inView, setInView] = React.useState<Set<number>>(
    () => new Set(SECTION_CARDS.map((_, index) => index)),
  )

  const plugin = React.useMemo(
    () =>
      Autoplay({
        delay: (scrollSnaps) => scrollSnaps.map((_, index) => (index === 0 ? 0 : 3000)),
        stopOnInteraction: false,
        stopOnMouseEnter: true,
        // An autoplaying carousel is the exact motion this setting exists to
        // stop, so it never starts for a visitor who has asked for less.
        playOnInit: !prefersReducedMotion(),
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
                  "w-full max-w-[240px] transition-transform duration-500 ease-out motion-reduce:transition-none",
                  CARD_TILTS[index],
                  inView.has(index) ? "scale-100" : "scale-0",
                  // Someone who asked for reduced motion still gets the tilt and
                  // the row, just no growing and shrinking.
                  "motion-reduce:scale-100",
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
      className="relative isolate scroll-mt-28 overflow-hidden bg-black px-5 py-16 sm:px-8 lg:px-12 lg:py-24"
    >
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
