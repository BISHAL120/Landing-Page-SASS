import Image from "next/image"
import Link from "next/link"

const STORES = [
  {
    name: "Sonic One",
    category: "Performance",
    image: "/design/storefronts-square/01-sonic-one-performance.png",
  },
  {
    name: "Luna Skincare",
    category: "Skincare",
    image: "/design/storefronts-square/02-luna-skincare.png",
  },
  {
    name: "Brewtopia",
    category: "Coffee",
    image: "/design/storefronts-square/03-brewtopia-coffee.png",
  },
  {
    name: "Nomad Bags",
    category: "Travel",
    image: "/design/storefronts-square/04-nomad-bags-travel.png",
  },
  {
    name: "Glow Light",
    category: "Home",
    image: "/design/storefronts-square/05-glow-light-home.png",
  },
]

function BackgroundArcs() {
  return (
    <svg
      aria-hidden
      viewBox="0 0 1600 600"
      preserveAspectRatio="none"
      className="pointer-events-none absolute left-1/2 top-1/2 -z-10 h-[340px] w-screen -translate-x-1/2 -translate-y-1/2 sm:h-[400px] lg:h-[600px]"
    >
      <defs>
        <linearGradient id="store-waves-glow" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#ffae00" stopOpacity="0" />
          <stop offset="30%" stopColor="#ffae00" stopOpacity="0.45" />
          <stop offset="50%" stopColor="#ffc24d" stopOpacity="1" />
          <stop offset="70%" stopColor="#ffae00" stopOpacity="0.45" />
          <stop offset="100%" stopColor="#ffae00" stopOpacity="0" />
        </linearGradient>
        <filter id="store-waves-blur" x="-10%" y="-300%" width="120%" height="700%">
          <feGaussianBlur stdDeviation="8" result="blur" />
        </filter>
      </defs>
      {[
        "M-50 35 C 300 10, 500 154, 800 149 C 1100 144, 1300 248, 1650 229",
        "M-50 125 C 300 100, 500 244, 800 239 C 1100 234, 1300 338, 1650 319",
        "M-50 215 C 300 190, 500 334, 800 329 C 1100 324, 1300 428, 1650 409",
        "M-50 305 C 300 280, 500 424, 800 419 C 1100 414, 1300 518, 1650 499",
        "M-50 395 C 300 370, 500 514, 800 509 C 1100 504, 1300 608, 1650 589",
      ].map((d, index) => (
        <g key={d}>
          {/* soft glow halo */}
          <path
            d={d}
            stroke="url(#store-waves-glow)"
            strokeWidth="10"
            fill="none"
            strokeLinecap="round"
            filter="url(#store-waves-blur)"
            opacity={index === 2 || index === 3 ? 0.8 : 0.5}
          />
          {/* crisp core */}
          <path
            d={d}
            stroke="url(#store-waves-glow)"
            strokeWidth="1.2"
            fill="none"
            strokeLinecap="round"
            opacity={index === 2 || index === 3 ? 0.95 : 0.7}
          />
        </g>
      ))}
    </svg>
  )
}

function StoreCard({ store }: { store: (typeof STORES)[number] }) {
  return (
    <article className="group relative aspect-square w-full overflow-hidden rounded-2xl border border-white/10 bg-[#121212] transition-colors hover:border-[#FF5C00]/40">
      <Image
        src={store.image}
        alt={`${store.name} example storefront`}
        fill
        sizes="(min-width: 1024px) 20vw, (min-width: 640px) 50vw, 100vw"
        className="object-cover transition-transform duration-500 group-hover:scale-[1.03] motion-reduce:transition-none motion-reduce:group-hover:scale-100"
      />
    </article>
  )
}

function StoreCardWithPill({ store }: { store: (typeof STORES)[number] }) {
  return (
    <div className="flex flex-col">
      <StoreCard store={store} />
      <div className="mt-3 flex justify-center">
        <span className="inline-flex items-center rounded-full border border-[#FF5C00]/40 bg-black/60 px-3 py-1 text-[10px] font-semibold uppercase tracking-wide text-[#FF5C00]">
          {store.category}
        </span>
      </div>
    </div>
  )
}

export function StoreExamplesSection() {
  const [featured, ...rest] = STORES

  return (
    <section
      id="store-examples"
      aria-labelledby="store-examples-heading"
      // `overflow-hidden` for the same reason its siblings have it: the glow
      // inside is `w-screen`. `scroll-mt-28` keeps the sticky header off the
      // heading when the nav links here.
      className="relative isolate scroll-mt-28 overflow-hidden bg-black px-5 py-16 sm:px-8 lg:px-12 lg:py-24"
    >
      <BackgroundArcs />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -top-40 right-0 h-96 w-96 rounded-full bg-[#FF5C00]/10 blur-[120px]"
      />

      <div className="relative mx-auto max-w-[1440px]">
        {/* Intro */}
        <div className="mx-auto max-w-3xl text-center">
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-[#FF5C00]">
            Example Storefronts
          </p>
          <h2
            id="store-examples-heading"
            className="mt-3 text-3xl font-semibold tracking-tight text-white sm:text-4xl lg:text-5xl"
          >
            Stores Built with Bikry
          </h2>
          <p className="mt-4 text-base text-pretty text-white/60 sm:text-lg">
            Example storefronts built with Bikry sections — templates that show
            what a single-product store can look like, not live merchants.
          </p>
        </div>

        {/* Cards */}
        <div className="mt-10 sm:mt-12">
          {/* Mobile + tablet: featured card full width, then 2x2 grid */}
          <div className="grid grid-cols-2 gap-4 lg:hidden">
            <div className="col-span-2">
              <StoreCardWithPill store={featured} />
            </div>
            <StoreCardWithPill store={rest[0]} />
            <StoreCardWithPill store={rest[1]} />
            <StoreCardWithPill store={rest[2]} />
            <StoreCardWithPill store={rest[3]} />
          </div>

          {/* Tablet landscape + desktop: single row of 5 */}
          <div className="hidden gap-4 lg:grid lg:grid-cols-5 lg:gap-5">
            {STORES.map((store) => (
              <StoreCardWithPill key={store.name} store={store} />
            ))}
          </div>
        </div>

        {/* CTA */}
        <div className="mt-12 text-center sm:mt-14">
          <Link
            href="/#marketplace"
            className="inline-flex items-center gap-2 rounded-full border-2 border-[#FF5C00] px-8 py-3 text-sm font-semibold text-white transition-colors hover:bg-[#FF5C00] hover:shadow-[0_0_24px_rgba(255,92,0,0.35)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FF5C00]"
          >
            View More Examples
          </Link>
        </div>
      </div>
    </section>
  )
}
