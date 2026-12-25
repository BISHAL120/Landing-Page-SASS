import Link from "next/link"
import Image from "next/image"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  BubbleChatIcon,
  CheckmarkCircle01Icon,
  DeliveryTruck01Icon,
  Image01Icon,
  LockIcon,
  Package01Icon,
  ReturnRequestIcon,
  Shield01Icon,
  ShoppingCart01Icon,
  StarIcon,
} from "@hugeicons/core-free-icons"

import { cn } from "@/lib/utils"

const LEFT_CARDS = [
  { label: "Hero", icon: Image01Icon },
  { label: "Product", icon: Package01Icon },
  { label: "Gallery", icon: Image01Icon },
]

const RIGHT_CARDS = [
  { label: "FAQ", icon: BubbleChatIcon },
  { label: "Reviews", icon: StarIcon },
  { label: "Checkout", icon: ShoppingCart01Icon },
]

const PRODUCT_PERKS = [
  { label: "Delivery inside Dhaka", icon: DeliveryTruck01Icon },
  { label: "Easy returns", icon: ReturnRequestIcon },
  { label: "1-year warranty", icon: Shield01Icon },
]

const CHECKOUT_TRUST = [
  { label: "Secure Checkout", icon: LockIcon },
  { label: "Fast Delivery", icon: DeliveryTruck01Icon },
  { label: "Satisfaction Guarantee", icon: CheckmarkCircle01Icon },
]

function FeatureCard({ label, icon }: { label: string; icon: typeof Image01Icon }) {
  return (
    <div className="w-25 h-25 md:w-35 md:h-35 flex flex-col items-center justify-center gap-2.5 rounded-xl border border-[#FF5C00]/90 bg-[#141414] px-3.5 py-2.5 shadow-[0_0_20px_rgba(255,92,0,0.35)] md:shadow-[0_0_30px_rgba(255,92,0,0.65)]">
      <div className="text-[#FF5C00]">
        <HugeiconsIcon icon={icon} className="size-7" strokeWidth={2} />
      </div>
      <p className="text-sm font-medium text-white">{label}</p>
    </div>
  )
}

function ConnectionCurve({ flip = false, className }: { flip?: boolean; className?: string }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 100 100"
      className={cn("h-18 w-18 text-[#FF5C00]", flip && "-scale-x-100", className)}
      fill="none"
    >
      <path
        d="M0 50 C 35 50, 45 15, 95 15"
        stroke="currentColor"
        strokeWidth="5.5"
        strokeDasharray="4 4"
        opacity="1"
      />
    </svg>
  )
}

function BackgroundGlowArc() {
  return (
    <div>
      <div className="hidden md:block">
        <svg
          aria-hidden
          viewBox="0 0 1600 600"
          preserveAspectRatio="none"
          className="pointer-events-none absolute left-1/2 top-1/2 -z-10 h-[340px] w-[1500px] -translate-x-1/2 -translate-y-1/2 sm:h-[300px] xl:h-[600px] sm:w-screen "
        >
          <defs>
            <filter id="hero-arc-glow" x="-20%" y="-200%" width="140%" height="500%">
              <feGaussianBlur stdDeviation="14" result="blur" />
            </filter>
          </defs>
          {/* soft glow underlay */}
          <path
            d="M-50 500 C 300 300, 550 260, 850 260 C 1150 260, 1400 350, 1700 500"
            stroke="#FF5C00"
            className="stroke-[30px] md:stroke-[40px]"
            fill="none"
            filter="url(#hero-arc-glow)"
            opacity="0.95"
          />
          {/* crisp line on top */}
          <path
            d="M-50 500 C 300 300, 550 260, 850 260 C 1150 260, 1400 350, 1700 500"
            stroke="#FF5C00"
            strokeWidth=".5"
            fill="none"
            opacity="0.5"
          />
        </svg>
        <svg
          aria-hidden
          viewBox="0 0 1600 600"
          preserveAspectRatio="none"
          className="pointer-events-none absolute left-1/2 top-1/2 -z-10 h-[340px] w-[1500px] -translate-x-1/2 -translate-y-1/2 sm:h-[300px] xl:h-[600px] sm:w-screen "
        >
          <defs>
            <filter id="hero-arc-glow2" x="-20%" y="-200%" width="140%" height="500%">
              <feGaussianBlur stdDeviation="14" result="blur" />
            </filter>
          </defs>
          {/* soft glow underlay */}
          <path
            d="M-50 500 C 300 300, 550 260, 850 260 C 1150 260, 1400 350, 1700 500"
            stroke="#FF5C00"
            className="stroke-[30px] md:stroke-[20px]"
            fill="none"
            filter="url(#hero-arc-glow2)"
            opacity="0.95"
          />
          {/* crisp line on top */}
          <path
            d="M-50 500 C 300 300, 550 260, 850 260 C 1150 260, 1400 350, 1700 500"
            stroke="#FF5C00"
            strokeWidth=".5"
            fill="none"
            opacity="0.5"
          />
        </svg>
      </div>
      <div className="md:hidden">
        <svg
          aria-hidden
          viewBox="0 0 1600 800"
          preserveAspectRatio="none"
          className="pointer-events-none absolute left-1/2 top-1/2 -z-10 h-[48vw] w-screen -translate-x-1/2 -translate-y-1/2 sm:h-[30vw]"
        >
          <defs>
            <filter id="hero-arc-glow-mobile" x="-10%" y="-10%" width="120%" height="120%">
              <feGaussianBlur stdDeviation="14" result="blur" />
            </filter>
          </defs>
          {/* soft glow underlay */}
          <path
            d="M -50 800 A 800 800 0 0 1 1650 990"
            stroke="#FF5C00"
            strokeWidth="40"
            fill="none"
            filter="url(#hero-arc-glow-mobile)"
            opacity="0.95"
          />
          {/* crisp line on top */}
          <path
            d="M -50 800 A 800 800 0 0 1 1650 990"
            stroke="#FF5C00"
            strokeWidth=".5"
            fill="none"
            opacity="0.5"
          />
        </svg>
        <svg
          aria-hidden
          viewBox="0 0 1600 800"
          preserveAspectRatio="none"
          className="pointer-events-none absolute left-1/2 top-1/2 -z-10 h-[48vw] w-screen -translate-x-1/2 -translate-y-1/2 sm:h-[30vw]"
        >
          <defs>
            <filter id="hero-arc-glow-mobile2" x="-10%" y="-10%" width="120%" height="120%">
              <feGaussianBlur stdDeviation="14" result="blur" />
            </filter>
          </defs>
          {/* soft glow underlay */}
          <path
            d="M -50 800 A 800 800 0 0 1 1650 990"
            stroke="#FF5C00"
            strokeWidth="40"
            fill="none"
            filter="url(#hero-arc-glow-mobile2)"
            opacity="0.95"
          />
          {/* crisp line on top */}
          <path
            d="M -50 800 A 800 800 0 0 1 1650 990"
            stroke="#FF5C00"
            strokeWidth=".5"
            fill="none"
            opacity="0.5"
          />
        </svg>
      </div>
    </div>
  )
}

function SideCardRow({
  label,
  icon,
  side,
}: {
  label: string
  icon: typeof Image01Icon
  side: "left" | "right"
}) {
  const curve = <ConnectionCurve flip={side === "right"} />
  return (
    <div className="flex items-center gap-4">
      {side === "left" ? (
        <>
          <FeatureCard label={label} icon={icon} />
          {curve}
        </>
      ) : (
        <>
          {curve}
          <FeatureCard label={label} icon={icon} />
        </>
      )}
    </div>
  )
}

function BrowserMockup() {
  return (
    <div className="relative w-full">
      {/* Orange glow behind mockup */}
      <div
        aria-hidden
        className="absolute inset-0 -z-10 mx-auto h-[120%] w-[85%] -translate-y-[10%] rounded-full bg-[#FF5C00]/20 blur-[110px]"
      />

      <div className="overflow-hidden rounded-2xl border border-white/10 bg-black shadow-[0_0_80px_rgba(0,0,0,0.8)]">
        {/* Browser chrome */}
        <div className="flex items-center gap-3 border-b border-white/10 bg-[#0a0a0a] px-4 py-3">
          <div className="flex shrink-0 gap-1.5">
            <span className="size-3 rounded-full bg-[#FF5F57]" />
            <span className="size-3 rounded-full bg-[#FEBC2E]" />
            <span className="size-3 rounded-full bg-[#28C840]" />
          </div>
          <div className="mx-auto flex min-w-0 items-center gap-2 rounded-md bg-[#1a1a1a] px-4 py-1.5 text-xs text-white/70">
            <HugeiconsIcon icon={LockIcon} className="size-3 text-white/55" strokeWidth={2} />
            <span className="truncate">yourbrand.bikry.store</span>
          </div>
          <div className="flex shrink-0 items-center justify-center text-white/70">
            <HugeiconsIcon icon={ShoppingCart01Icon} className="size-4" strokeWidth={2} />
          </div>
        </div>

        {/* Store tabs */}
        <div className="text-white text-xl font-semibold border-b border-white/30 text-center p-3 sm:hidden">Sonic One</div>
        <div className="flex items-center gap-6 border-b border-white/10 px-6 pt-4 text-xs font-medium text-white/50 sm:px-8">
          <span className="text-white text-xl pb-3 font-semibold hidden sm:flex">Sonic One</span>
          <span className="border-b-2 border-[#FF5C00] pb-3 text-white">Features</span>
          <span className="pb-3">Specs</span>
          <span className="pb-3">Reviews</span>
          <span className="pb-3">FAQ</span>
        </div>

        {/* Store content */}
        <div className="relative p-6 sm:p-8">
          {/* Product info */}
          <div className="relative z-10 flex flex-col justify-center">
            <p className="text-xs font-semibold tracking-wide text-[#FF5C00] uppercase">Sonic One</p>
            <h3 className="mt-2 text-2xl font-semibold tracking-tight text-white sm:text-3xl">
              Noise Cancelling Headphones
            </h3>
            <p className="mt-2 text-sm text-white/60">
              Immerse yourself in pure sound. Built for focus. Made for comfort.
            </p>
            <p className="mt-4 text-3xl font-bold text-white sm:text-4xl">৳2,900</p>

            <div className="mt-5 inline-flex w-fit items-center gap-2 rounded-lg bg-[#FF5C00] px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#FF6A1A]">
              <HugeiconsIcon icon={ShoppingCart01Icon} className="size-4" strokeWidth={2} />
              Add to Cart
            </div>

            <ul className="mt-6 space-y-2.5">
              {PRODUCT_PERKS.map((perk) => (
                <li key={perk.label} className="flex items-center gap-2.5 text-sm text-white/80">
                  <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-[#FF5C00]/15 text-[#FF5C00]">
                    <HugeiconsIcon icon={perk.icon} className="size-3.5" strokeWidth={2} />
                  </span>
                  {perk.label}
                </li>
              ))}
            </ul>
          </div>

          {/* Product image - mobile (unchanged) */}
          <div className="flex items-center justify-center sm:hidden">
            <Image
              src="/design/storefront-hero-images/01-headphones.png"
              alt="Sonic One noise cancelling headphones"
              width={1672}
              height={941}
              priority
              className="w-full rounded-xl scale-125 object-contain z-0 absolute bottom-10 px-1 right-0"
            />
          </div>

          {/* Product image - large screen full-width background */}
          <div className="absolute inset-0 hidden sm:block" aria-hidden>
            <Image
              src="/design/storefront-hero-images/01-headphones.png"
              alt=""
              width={1672}
              height={941}
              priority
              className="h-full w-full object-contain z-0 absolute bottom-10 px-1 right-0"
            />
          </div>
        </div>

        {/* Trust strip */}
        <div className="flex flex-wrap items-center justify-center gap-x-8 gap-y-2 border-t border-white/10 bg-[#0a0a0a] px-6 py-3.5 text-xs text-white/60">
          {CHECKOUT_TRUST.map((item) => (
            <div key={item.label} className="flex items-center gap-1.5">
              <HugeiconsIcon icon={item.icon} className="size-3.5 text-[#FF5C00]" strokeWidth={2} />
              {item.label}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

export function HeroSection() {
  return (
    <section className="relative overflow-hidden bg-black">
      <div className="mx-auto flex min-h-[900px] w-full container flex-col justify-center px-4 py-16 sm:px-6 lg:px-8">
        <div className="relative isolate mx-auto max-w-3xl text-center">
          {/* Ambient glow behind the whole hero */}
          <BackgroundGlowArc />
          <h1 className="text-4xl font-semibold tracking-tight text-balance text-white sm:text-5xl lg:text-6xl">
            Build a Storefront That Sells
          </h1>
          <p className="mx-auto mt-5 max-w-xl text-base text-pretty text-[#d2cccc] sm:text-lg">
            Create, publish, and manage a high-converting single-product store
            for Bangladeshi customers — without writing code.
          </p>
          <div className="mt-8 flex flex-col items-center justify-center gap-3 sm:flex-row">
            <Link
              href="/signup"
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-[#FF5C00] px-6 py-3 text-sm font-semibold text-white transition-colors hover:bg-[#FF6A1A] hover:shadow-[0_0_24px_rgba(255,92,0,0.35)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FF5C00] sm:w-auto"
            >
              Create Your Store
            </Link>
            <Link
              href="/#store-examples"
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-white/15 bg-[#1A1A1A] px-6 py-3 text-sm font-semibold text-white transition-colors hover:bg-[#242424] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FF5C00] sm:w-auto"
            >
              View Example Stores
            </Link>
          </div>
        </div>

        {/* Mockup with side cards */}
        <div className="relative mx-auto mt-16 w-full max-w-3xl sm:mt-20 lg:max-w-none">
          <div className="relative lg:mx-auto lg:w-[calc(100%-31rem)] lg:max-w-4xl">
            {/* Left cards */}
            <div className="absolute top-1/2 right-full mr-4 hidden -translate-y-1/2 flex-col items-end gap-10 lg:flex">
              {LEFT_CARDS.map((card) => (
                <SideCardRow key={card.label} {...card} side="left" />
              ))}
            </div>

            {/* Right cards */}
            <div className="absolute top-1/2 left-full ml-4 hidden -translate-y-1/2 flex-col items-start gap-10 lg:flex">
              {RIGHT_CARDS.map((card) => (
                <SideCardRow key={card.label} {...card} side="right" />
              ))}
            </div>
            <BrowserMockup />
          </div>

          {/* Mobile/tablet fallback: cards below the mockup */}
          <div className="mt-10 grid grid-cols-3 gap-3 sm:grid-cols-3 place-items-center lg:hidden">
            {[...LEFT_CARDS, ...RIGHT_CARDS].map((card) => (
              <FeatureCard key={card.label} {...card} />
            ))}
          </div>
        </div>
      </div>
    </section>
  )
}
