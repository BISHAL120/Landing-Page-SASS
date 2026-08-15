import { SiteHeader } from "@/components/site-header"
import { HeroSection } from "@/components/hero-section"
import { StatsSection } from "@/components/landing/stats-section"
import { MarketplaceSection } from "@/components/landing/marketplace-section"
import { DashboardSection } from "@/components/landing/dashboard-section"
import { AnalyticsSection } from "@/components/landing/analytics-section"
import { StoreExamplesSection } from "@/components/landing/store-examples-section"
import { PricingSection } from "@/components/landing/pricing-section"
import { TestimonialsSection } from "@/components/landing/testimonials-section"
import { FaqSection } from "@/components/landing/faq-section"

export default function Page() {
  return (
    <div className="min-h-svh bg-black">
      <SiteHeader />
      <main>
        <HeroSection />
        <StatsSection />
        <MarketplaceSection />
        <DashboardSection />
        <AnalyticsSection />
        <StoreExamplesSection />
        <PricingSection />
        <TestimonialsSection />
        <FaqSection />
      </main>
    </div>
  )
}
