"use client"

import * as React from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import { StarIcon } from "@hugeicons/core-free-icons"

import { cn } from "@/lib/utils"
import {
  Carousel,
  CarouselContent,
  CarouselItem,
  CarouselNext,
  CarouselPrevious,
  type CarouselApi,
} from "@/components/ui/carousel"

const TESTIMONIALS = [
  {
    name: "Jessica M.",
    role: "Founder, Luna Skincare",
    quote: "I launched my storefront in one afternoon.",
    avatar: "/design/review-assets/profiles/jessica-m.png",
    preview: "/design/review-assets/store-heroes/luna-skincare-hero.png",
  },
  {
    name: "Derek T.",
    role: "Founder, Brewtopia",
    quote: "The sections look polished and convert well.",
    avatar: "/design/review-assets/profiles/derek-t.png",
    preview: "/design/review-assets/store-heroes/brewtopia-hero.png",
  },
  {
    name: "Priya S.",
    role: "Founder, Glow Light",
    quote: "Orders and customers are finally easy to manage.",
    avatar: "/design/review-assets/profiles/priya-s.png",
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

function TestimonialCard({ testimonial }: { testimonial: (typeof TESTIMONIALS)[number] }) {
  return (
    <div className="flex h-full flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#121212]">
      {/* Avatar + rating */}
      <div className="flex items-center justify-between px-5 pt-5">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={testimonial.avatar}
          alt={testimonial.name}
          className="size-12 rounded-full object-cover ring-2 ring-[#FF5C00]/40"
        />
        <div className="flex gap-0.5">
          {Array.from({ length: 5 }).map((_, i) => (
            <HugeiconsIcon
              key={i}
              icon={StarIcon}
              className="size-4 text-[#FF5C00]"
              strokeWidth={2}
            />
          ))}
        </div>
      </div>

      {/* Quote */}
      <blockquote className="px-5 pt-4 text-lg font-semibold leading-snug tracking-tight text-white">
        &ldquo;{testimonial.quote}&rdquo;
      </blockquote>

      {/* Divider + attribution */}
      <div className="px-5 pb-5 pt-4">
        <div className="h-px w-full bg-white/10" />
        <p className="mt-3 text-sm font-semibold text-white">{testimonial.name}</p>
        <p className="mt-0.5 text-xs text-white/50">{testimonial.role}</p>
      </div>

      {/* Storefront preview — inset with its own rounded corners */}
      <div className="mt-auto px-5 pb-5 pt-4">
        <div className="overflow-hidden rounded-xl border border-white/10">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={testimonial.preview}
            alt={`${testimonial.name} storefront preview`}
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
    setCurrent(carouselApi.selectedScrollSnap())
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
      id="testimonials"
      aria-labelledby="testimonials-heading"
      className="relative isolate overflow-hidden bg-black px-5 py-16 sm:px-8 lg:px-12 lg:py-24"
    >
      <h2 id="testimonials-heading" className="sr-only">
        Loved by merchants
      </h2>
      <BackgroundGlow />

      <div className="relative mx-auto max-w-[1440px]">
        {/* Intro */}
        <div className="mx-auto max-w-3xl text-center">
          <span className="inline-flex items-center rounded-full border border-[#FF5C00]/40 px-4 py-1.5 text-xs font-semibold uppercase tracking-[0.2em] text-[#FF5C00]">
            Loved by Merchants
          </span>
          <h2 className="mt-5 text-3xl font-semibold tracking-tight text-white sm:text-4xl lg:text-5xl">
            Built for People Who Sell
          </h2>
        </div>

        {/* Carousel */}
        <div className="mt-12 sm:mt-16">
          <Carousel
            setApi={handleApi}
            opts={{
              align: "center",
              loop: true,
              dragFree: true,
              slidesToScroll: 1,
            }}
            className="w-full"
          >
            <CarouselContent className="-ml-4 sm:-ml-5">
              {TESTIMONIALS.map((testimonial) => (
                <CarouselItem
                  key={testimonial.name}
                  className="basis-[85%] pl-4 sm:basis-[55%] sm:pl-5 lg:basis-[42%]"
                >
                  <TestimonialCard testimonial={testimonial} />
                </CarouselItem>
              ))}
            </CarouselContent>
            <CarouselPrevious className="left-0 border-white/15 bg-[#1a1a1a] text-white hover:bg-[#242424] hover:text-[#FF5C00] sm:-left-5" />
            <CarouselNext className="right-0 border-white/15 bg-[#1a1a1a] text-white hover:bg-[#242424] hover:text-[#FF5C00] sm:-right-5" />
          </Carousel>
        </div>

        {/* Pagination dots */}
        <div className="mt-8 flex items-center justify-center gap-2">
          {TESTIMONIALS.map((testimonial, index) => (
            <button
              key={testimonial.name}
              type="button"
              aria-label={`Go to testimonial ${index + 1}`}
              onClick={() => api?.scrollTo(index)}
              className={cn(
                "size-2 rounded-full transition-all",
                current === index
                  ? "w-6 bg-[#FF5C00]"
                  : "bg-white/20 hover:bg-white/40",
              )}
            />
          ))}
        </div>
      </div>
    </section>
  )
}
