import Link from "next/link"

// Small white "star" dots scattered above the planet horizon
const STARS = [
  { cx: 120, cy: 60, r: 1.5 },
  { cx: 210, cy: 30, r: 1 },
  { cx: 330, cy: 80, r: 1.2 },
  { cx: 450, cy: 40, r: 1 },
  { cx: 560, cy: 70, r: 1.5 },
  { cx: 690, cy: 35, r: 1 },
  { cx: 800, cy: 65, r: 1.3 },
  { cx: 920, cy: 25, r: 1 },
  { cx: 1010, cy: 55, r: 1.4 },
  { cx: 1100, cy: 40, r: 1 },
  { cx: 150, cy: 110, r: 1 },
  { cx: 380, cy: 125, r: 1.2 },
  { cx: 640, cy: 115, r: 1 },
  { cx: 870, cy: 100, r: 1 },
  { cx: 1050, cy: 95, r: 1.3 },
]

function PlanetGlow() {
  return (
    <svg
      aria-hidden
      viewBox="0 0 1200 300"
      preserveAspectRatio="none"
      className="pointer-events-none absolute bottom-0 left-0 h-full w-full"
    >
      <defs>
        <linearGradient id="planet-arc-glow" x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stopColor="#ffae00" stopOpacity="0" />
          <stop offset="35%" stopColor="#ffae00" stopOpacity="0.35" />
          <stop offset="62%" stopColor="#ffc24d" stopOpacity="0.9" />
          <stop offset="70%" stopColor="#ffd27a" stopOpacity="1" />
          <stop offset="78%" stopColor="#ffc24d" stopOpacity="0.9" />
          <stop offset="100%" stopColor="#ffae00" stopOpacity="0" />
        </linearGradient>
        <radialGradient id="sun-glow" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#ffffff" stopOpacity="1" />
          <stop offset="20%" stopColor="#ffd27a" stopOpacity="0.9" />
          <stop offset="55%" stopColor="#ffae00" stopOpacity="0.4" />
          <stop offset="100%" stopColor="#ffae00" stopOpacity="0" />
        </radialGradient>
      </defs>

      {/* Planet surface glow — a broad soft band rising from the bottom */}
      <ellipse
        cx="600"
        cy="330"
        rx="700"
        ry="260"
        fill="url(#sun-glow)"
        opacity="0.08"
      />

      {/* Diffuse glow above the horizon */}
      <path
        d="M-50 250 C 250 170, 500 140, 700 150 C 900 160, 1080 190, 1250 250"
        stroke="#ffae00"
        strokeWidth="40"
        fill="none"
        strokeLinecap="round"
        opacity="0.12"
      />

      {/* Thin crisp planet horizon arc — brightest at the sun */}
      <path
        d="M-50 250 C 250 170, 500 140, 700 150 C 900 160, 1080 190, 1250 250"
        stroke="url(#planet-arc-glow)"
        strokeWidth="1.5"
        fill="none"
        strokeLinecap="round"
        opacity="0.95"
      />

      {/* Bright glowing sun dot at middle-right */}
      <circle cx="840" cy="165" r="3" fill="#ffffff" />
      <circle cx="840" cy="165" r="9" fill="url(#sun-glow)" />
      <circle cx="840" cy="165" r="22" fill="url(#sun-glow)" opacity="0.5" />
      <circle cx="840" cy="165" r="45" fill="url(#sun-glow)" opacity="0.25" />

      {/* Stars scattered above the horizon */}
      {STARS.map((star) => (
        <circle
          key={`${star.cx}-${star.cy}`}
          cx={star.cx}
          cy={star.cy}
          r={star.r}
          fill="#ffffff"
          opacity="0.7"
        />
      ))}
    </svg>
  )
}

export function FinalCtaSection() {
  return (
    <section
      aria-labelledby="final-cta-heading"
      className="relative isolate bg-black px-5 py-16 sm:px-8 lg:px-12 lg:py-20"
    >
      <div className="relative mx-auto max-w-[1200px]">
        <div className="relative overflow-hidden rounded-3xl border border-[#FF5C00]/25 bg-[#0f0f0f]">
          <PlanetGlow />

          {/* Two-column layout: text left, buttons right */}
          <div className="relative z-10 grid items-center gap-8 px-6 py-14 sm:px-12 sm:py-16 lg:grid-cols-[1.2fr_1fr]">
            <div>
              <h2
                id="final-cta-heading"
                className="text-3xl font-semibold tracking-tight text-balance text-white sm:text-4xl lg:text-5xl"
              >
                Ready to Build Your High-Converting Storefront?
              </h2>
              <p className="mt-4 text-base text-pretty text-white/60 sm:text-lg">
                Launch your first store today&mdash;no coding required.
              </p>
            </div>

            <div className="flex flex-col gap-3 sm:flex-row lg:flex-col xl:flex-row">
              <Link
                href="/register"
                className="inline-flex items-center justify-center rounded-lg bg-[#FF5C00] px-6 py-3 text-sm font-semibold text-white transition-colors hover:bg-[#FF6A1A] hover:shadow-[0_0_24px_rgba(255,92,0,0.35)]"
              >
                Create Your Store
              </Link>
              <Link
                href="/examples"
                className="inline-flex items-center justify-center rounded-lg border border-white/15 bg-[#1A1A1A] px-6 py-3 text-sm font-semibold text-white transition-colors hover:bg-[#242424]"
              >
                View Live Stores
              </Link>
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}
