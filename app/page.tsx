import { SiteHeader } from "@/components/site-header"
import { HeroSection } from "@/components/hero-section"

export default function Page() {
  return (
    <div className="min-h-svh bg-black">
      <SiteHeader />
      <main>
        <HeroSection />
      </main>
    </div>
  )
}
