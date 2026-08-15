import Link from "next/link"

function CtaGlowArc() {
  return (
    <svg
      aria-hidden
      viewBox="0 0 1200 300"
      preserveAspectRatio="none"
      className="pointer-events-none absolute bottom-0 left-0 h-[60%] w-full"
    >
      <defs>
        <linearGradient id="cta-arc-glow" x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stopColor="#ffae00" stopOpacity="0" />
          <stop offset="30%" stopColor="#ffae00" stopOpacity="0.5" />
          <stop offset="50%" stopColor="#ffc24d" stopOpacity="1" />
          <stop offset="70%" stopColor="#ffae00" stopOpacity="0.5" />
          <stop offset="100%" stopColor="#ffae00" stopOpacity="0" />
        </linearGradient>
        <filter id="cta-arc-blur" x="-20%" y="-200%" width="140%" height="500%">
          <feGaussianBlur stdDeviation="12" result="blur" />
        </filter>
      </defs>
      {/* soft blurred halo */}
      <path
        d="M-50 240 C 300 130, 600 90, 850 110 C 1000 120, 1120 150, 1250 230"
        stroke="url(#cta-arc-glow)"
        strokeWidth="14"
        fill="none"
        strokeLinecap="round"
        filter="url(#cta-arc-blur)"
        opacity="0.7"
      />
      {/* crisp core */}
      <path
        d="M-50 240 C 300 130, 600 90, 850 110 C 1000 120, 1120 150, 1250 230"
        stroke="url(#cta-arc-glow)"
        strokeWidth="1.5"
        fill="none"
        strokeLinecap="round"
        opacity="0.9"
      />
      {/* bright flare at the arc peak */}
      <circle cx="640" cy="96" r="4" fill="#ffc24d" opacity="0.9" />
      <circle cx="640" cy="96" r="14" fill="#ffc24d" opacity="0.25" />
      <circle cx="640" cy="96" r="30" fill="#ffc24d" opacity="0.1" />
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
        <div className="relative overflow-hidden rounded-3xl border border-[#FF5C00]/30 bg-[#0f0f0f] px-6 py-14 sm:px-12 sm:py-16">
          <CtaGlowArc />

          <div className="relative z-10 max-w-2xl">
            <h2
              id="final-cta-heading"
              className="text-3xl font-semibold tracking-tight text-balance text-white sm:text-4xl lg:text-5xl"
            >
              Ready to Build Your High-Converting Storefront?
            </h2>
            <p className="mt-4 text-base text-pretty text-white/60 sm:text-lg">
              Launch your first store today&mdash;no coding required.
            </p>

            <div className="mt-8 flex flex-col gap-3 sm:flex-row sm:items-center">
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
