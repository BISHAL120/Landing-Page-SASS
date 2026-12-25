"use client"

import * as React from "react"

import { cn } from "@/lib/utils"
import {
  Carousel,
  CarouselContent,
  CarouselItem,
  CarouselNext,
  CarouselPrevious,
  type CarouselApi,
} from "@/components/ui/carousel"

const USE_CASES = [
  {
    name: "Luna Skincare",
    category: "Skincare",
    description: "A single-product page for a serum, cream or skincare routine.",
    preview: "/design/review-assets/store-heroes/luna-skincare-hero.png",
  },
  {
    name: "Brewtopia",
    category: "Coffee",
    description: "A focused storefront for a coffee brand, roast or brew kit.",
    preview: "/design/review-assets/store-heroes/brewtopia-hero.png",
  },
  {
    name: "Glow Light",
    category: "Home",
    description: "A one-product home goods page with gallery and product details.",
    preview: "/design/review-assets/store-heroes/glow-light-hero.png",
  },
]

function BackgroundGlow() {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute left-1/2 top-1/2 -z-10 h-[420px] w-[720px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#FF5C00]/10 blur-[140px]"
    />
  )
}

function UseCaseCard({
  useCase,
  active = false,
}: {
  useCase: (typeof USE_CASES)[number]
  active?: boolean
}) {
  return (
    <div
      className={cn(
        "flex h-full flex-col overflow-hidden rounded-2xl border bg-[#121212] transition-all duration-300",
        active
          ? "border-[#FF5C00] shadow-[0_0_40px_rgba(255,92,0,0.35)]"
          : "border-white/10",
      )}
    >
      {/* Category + example label */}
      <div className="flex items-center justify-between gap-3 px-5 pt-5">
        <span className="inline-flex items-center rounded-full border border-[#FF5C00]/40 bg-black/60 px-3 py-1 text-[10px] font-semibold uppercase tracking-wide text-[#FF5C00]">
          {useCase.category}
        </span>
        <span className="text-[11px] font-medium uppercase tracking-wide text-white/60">
          Example store
        </span>
      </div>

      {/* Name + description */}
      <div className="px-5 pt-4">
        <h3 className="text-lg font-semibold leading-snug tracking-tight text-white">
          {useCase.name}
        </h3>
        <p className="mt-2 text-sm leading-relaxed text-white/60">
          {useCase.description}
        </p>
      </div>

      {/* Divider */}
      <div className="px-5 pb-5 pt-4">
        <div className="h-px w-full bg-white/10" />
      </div>

      {/* Storefront preview — inset with its own rounded corners */}
      <div className="mt-auto px-5 pb-5 pt-4">
        <div className="overflow-hidden rounded-xl border border-white/10">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={useCase.preview}
            alt={`${useCase.name} example storefront preview`}
            loading="lazy"
            className="aspect-[16/9] w-full object-cover"
          />
        </div>
      </div>
    </div>
  )
}

export function TestimonialsSection() {
  const [api, setApi] = React.useState<CarouselApi>()
  const [current, setCurrent] = React.useState(0)

  const updateCurrent = React.useCallback((carouselApi: CarouselApi | undefined) => {
    if (!carouselApi) return
    // In loop mode Embla's selectedScrollSnap can lag or point between snaps
    // under dragFree; slidesInView() returns the real slide indexes currently
    // visible (no clones in Embla v8). Prefer the slide whose snap is selected,
    // falling back to the first slide in view.
    const inView = carouselApi.slidesInView()
    if (!inView.length) return
    const snap = carouselApi.selectedScrollSnap()
    const index = inView[Math.min(snap, inView.length - 1)]
    setCurrent(index % USE_CASES.length)
  }, [])

  const handleApi = React.useCallback(
    (carouselApi: CarouselApi | undefined) => {
      setApi(carouselApi)
      updateCurrent(carouselApi)
    },
    [updateCurrent],
  )

  React.useEffect(() => {
    if (!api) return
    const onSelect = () => updateCurrent(api)
    api.on("select", onSelect)
    api.on("reInit", onSelect)
    return () => {
      api.off("select", onSelect)
      api.off("reInit", onSelect)
    }
  }, [api, updateCurrent])

  return (
    <section
      id="use-cases"
      aria-labelledby="use-cases-heading"
      className="relative isolate overflow-hidden bg-black px-5 py-16 sm:px-8 lg:px-12 lg:py-24"
    >
      <BackgroundGlow />

      <div className="relative mx-auto max-w-[1440px]">
        {/* Intro */}
        <div className="mx-auto max-w-3xl text-center">
          <span className="inline-flex items-center rounded-full border border-[#FF5C00]/40 px-4 py-1.5 text-xs font-semibold uppercase tracking-[0.2em] text-[#FF5C00]">
            Example Stores
          </span>
          <h2
            id="use-cases-heading"
            className="mt-5 text-3xl font-semibold tracking-tight text-white sm:text-4xl lg:text-5xl"
          >
            Built for People Who Sell
          </h2>
        </div>

        {/* Carousel */}
        <div className="mt-12 sm:mt-16">
          <Carousel
            setApi={handleApi}
            aria-label="Example stores carousel"
            opts={{
              align: "center",
              loop: true,
              dragFree: true,
              slidesToScroll: 1,
            }}
            className="w-full"
          >
            <CarouselContent className="-ml-4 sm:-ml-5">
              {USE_CASES.map((useCase, index) => (
                <CarouselItem
                  key={useCase.name}
                  className="basis-[85%] pl-4 sm:basis-[55%] sm:pl-5 lg:basis-[42%]"
                >
                  <UseCaseCard
                    useCase={useCase}
                    active={current === index}
                  />
                </CarouselItem>
              ))}
            </CarouselContent>
            {/* Controls sit in a row below the cards rather than floating over
                the slide edges, where they covered card content. */}
            <div className="mt-8 flex items-center justify-center gap-4">
              <CarouselPrevious className="static shrink-0 border-white/15 bg-[#1a1a1a] text-white hover:bg-[#242424] hover:text-[#FF5C00] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FF5C00]" />

              <div className="flex items-center gap-2" aria-live="polite">
                {USE_CASES.map((useCase, index) => (
                  <button
                    key={useCase.name}
                    type="button"
                    aria-label={`Go to example store ${index + 1}`}
                    aria-current={current === index ? "true" : undefined}
                    onClick={() => api?.scrollTo(index)}
                    className={cn(
                      "size-2 rounded-full transition-all focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FF5C00]",
                      current === index
                        ? "w-6 bg-[#FF5C00]"
                        : "bg-white/25 hover:bg-white/45",
                    )}
                  />
                ))}
              </div>

              <CarouselNext className="static shrink-0 border-white/15 bg-[#1a1a1a] text-white hover:bg-[#242424] hover:text-[#FF5C00] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FF5C00]" />
            </div>
          </Carousel>
        </div>
      </div>
    </section>
  )
}
