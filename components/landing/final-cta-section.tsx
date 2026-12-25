import Link from "next/link"

// Small white "star" dots scattered above the planet horizon
const STARS = [
  { cx: 120, cy: 200, r: 1.5 },
  { cx: 210, cy: 170, r: 1 },
  { cx: 330, cy: 185, r: 1.2 },
  { cx: 450, cy: 165, r: 1 },
  { cx: 560, cy: 190, r: 1.5 },
  { cx: 690, cy: 160, r: 1 },
  { cx: 800, cy: 180, r: 1.3 },
  { cx: 920, cy: 155, r: 1 },
  { cx: 1010, cy: 175, r: 1.4 },
  { cx: 1100, cy: 160, r: 1 },
  { cx: 150, cy: 140, r: 1 },
  { cx: 380, cy: 130, r: 1.2 },
  { cx: 640, cy: 145, r: 1 },
  { cx: 870, cy: 135, r: 1 },
  { cx: 1050, cy: 125, r: 1.3 },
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
          <stop offset="30%" stopColor="#ffae00" stopOpacity="0.4" />
          <stop offset="58%" stopColor="#ffc24d" stopOpacity="0.95" />
          <stop offset="66%" stopColor="#ffd27a" stopOpacity="1" />
          <stop offset="74%" stopColor="#ffc24d" stopOpacity="0.95" />
          <stop offset="100%" stopColor="#ffae00" stopOpacity="0" />
        </linearGradient>
        <radialGradient id="sun-glow" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#ffffff" stopOpacity="1" />
          <stop offset="18%" stopColor="#ffd27a" stopOpacity="0.95" />
          <stop offset="45%" stopColor="#ffae00" stopOpacity="0.5" />
          <stop offset="100%" stopColor="#ffae00" stopOpacity="0" />
        </radialGradient>
        <filter id="planet-arc-blur" x="-20%" y="-300%" width="140%" height="700%">
          <feGaussianBlur stdDeviation="6" result="blur" />
        </filter>
        <filter id="planet-halo-blur" x="-30%" y="-200%" width="160%" height="500%">
          <feGaussianBlur stdDeviation="18" result="blur" />
        </filter>
      </defs>

      {/* Soft planet glow rising from the bottom */}
      <ellipse
        cx="600"
        cy="360"
        rx="720"
        ry="220"
        fill="url(#sun-glow)"
        opacity="0.14"
      />

      {/* Wide blurred halo under the horizon arc */}
      <path
        d="M-50 268 C 250 235, 500 216, 720 220 C 950 225, 1100 245, 1250 272"
        stroke="#ffae00"
        strokeWidth="26"
        fill="none"
        strokeLinecap="round"
        filter="url(#planet-halo-blur)"
        opacity="0.5"
      />

      {/* Medium glow band */}
      <path
        d="M-50 268 C 250 235, 500 216, 720 220 C 950 225, 1100 245, 1250 272"
        stroke="url(#planet-arc-glow)"
        strokeWidth="6"
        fill="none"
        strokeLinecap="round"
        filter="url(#planet-arc-blur)"
        opacity="0.8"
      />

      {/* Thin crisp horizon arc — brightest at the sun */}
      <path
        d="M-50 268 C 250 235, 500 216, 720 220 C 950 225, 1100 245, 1250 272"
        stroke="url(#planet-arc-glow)"
        strokeWidth="1.6"
        fill="none"
        strokeLinecap="round"
        opacity="1"
      />

      {/* Bright glowing sun dot at middle-right */}
      <circle cx="840" cy="230" r="2.5" fill="#ffffff" />
      <circle cx="840" cy="230" r="7" fill="url(#sun-glow)" />
      <circle cx="840" cy="230" r="16" fill="url(#sun-glow)" opacity="0.6" />
      <circle cx="840" cy="230" r="34" fill="url(#sun-glow)" opacity="0.3" />
      <circle cx="840" cy="230" r="60" fill="url(#sun-glow)" opacity="0.15" />

      {/* Stars scattered above the horizon */}
      {STARS.map((star) => (
        <circle
          key={`${star.cx}-${star.cy}`}
          cx={star.cx}
          cy={star.cy}
          r={star.r}
          fill="#ffffff"
          opacity="0.8"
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
        {/* Orange ambient glow behind the CTA card */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-6 -bottom-16 top-10 -z-10 mx-auto max-w-[900px] rounded-[50%] bg-[#FF5C00]/20 blur-[120px]"
        />
        <div className="relative overflow-hidden rounded-3xl border border-[#FF5C00]/25 bg-[#0f0f0f] shadow-[0_0_80px_rgba(0,0,0,0.8),0_0_50px_rgba(255,92,0,0.22)]">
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
                href="/signup"
                className="inline-flex items-center justify-center rounded-lg bg-[#FF5C00] px-6 py-3 text-sm font-semibold text-white transition-colors hover:bg-[#FF6A1A] hover:shadow-[0_0_24px_rgba(255,92,0,0.35)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FF5C00]"
              >
                Create Your Store
              </Link>
              <Link
                href="/#store-examples"
                className="inline-flex items-center justify-center rounded-lg border border-white/15 bg-[#1A1A1A] px-6 py-3 text-sm font-semibold text-white transition-colors hover:bg-[#242424] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FF5C00]"
              >
                View Example Stores
              </Link>
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}
