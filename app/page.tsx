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
import { FinalCtaSection } from "@/components/landing/final-cta-section"
import { FooterSection } from "@/components/landing/footer-section"
import { listPublicPlans } from "@/lib/plans/public"

/**
 * The plans are read here rather than inside the section, because the section is
 * a client component - the billing toggle needs state - and prices come from the
 * database. Fetching on the server keeps the anon Supabase key and the query out
 * of the browser bundle entirely.
 */
export default async function Page() {
  const plans = await listPublicPlans()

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
        <PricingSection plans={plans} />
        <TestimonialsSection />
        <FaqSection />
        <FinalCtaSection />
      </main>
      <FooterSection />
    </div>
  )
}
