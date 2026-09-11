import type { Metadata } from "next"

import {
  DraftNotice,
  PageShell,
  ProseSection,
} from "@/components/marketing/page-shell"

export const metadata: Metadata = {
  title: "Privacy Policy — LaunchLayer",
  description:
    "What LaunchLayer collects, why we collect it, and the choices you have.",
}

const Page = () => {
  return (
    <PageShell
      title="Privacy Policy"
      intro="This policy explains what we collect when you use LaunchLayer, why we need it, and what control you have over it."
      updated="11 September 2026"
    >
      <DraftNotice />

      <ProseSection title="1. Who this covers">
        <p>
          This policy covers the LaunchLayer platform — the dashboard where you
          manage your workspace, and the storefronts we host on your behalf.
        </p>
        <p>
          If you are a shopper buying from a store built on LaunchLayer, the
          merchant running that store is the controller of your order data. They
          decide what to sell you and how to handle your information. We process
          it on their behalf and to operate the platform.
        </p>
      </ProseSection>

      <ProseSection title="2. What we collect">
        <p>To run your account and workspaces, we collect:</p>
        <ul className="flex list-disc flex-col gap-2 pl-5">
          <li>
            <span className="text-white/80">Account details</span> — your name,
            email address and password. Passwords are stored only as a salted
            hash by our authentication provider; we never see them.
          </li>
          <li>
            <span className="text-white/80">Workspace and store content</span> —
            the names, products, pages, images and settings you create.
          </li>
          <li>
            <span className="text-white/80">Order and customer data</span> — the
            details a shopper submits to buy from your store, and the payment
            reference your provider returns. Card numbers are handled by the
            payment provider and never reach our servers.
          </li>
          <li>
            <span className="text-white/80">Usage and analytics</span> — page
            views and similar events about your storefront, used to produce the
            analytics you see in the dashboard.
          </li>
          <li>
            <span className="text-white/80">Technical data</span> — IP address,
            browser and device information, and security logs.
          </li>
        </ul>
      </ProseSection>

      <ProseSection title="3. Why we use it">
        <p>
          We use this information to provide the service you asked for, to keep
          accounts and payments secure, to enforce plan limits, and to diagnose
          problems. Where we send product or service messages, you can opt out
          of anything that is not essential to your account.
        </p>
      </ProseSection>

      <ProseSection title="4. Cookies">
        <p>
          We use strictly necessary cookies to keep you signed in and to protect
          against request forgery. Advertising and conversion tracking is
          configured per store by the merchant, and is only loaded where the
          applicable consent policy permits it.
        </p>
      </ProseSection>

      <ProseSection title="5. Sharing">
        <p>
          We share data with the providers that make the platform work —
          hosting, database, email delivery and payment processing. They act on
          our instructions.
        </p>
        <p>
          We do not sell personal data. We may disclose information where the law
          requires it, or to protect the service and its users from abuse.
        </p>
      </ProseSection>

      <ProseSection title="6. Retention and deletion">
        <p>
          We keep content for as long as your workspace exists. When a workspace
          is deleted, we remove or anonymise eligible records and schedule
          stored files for deletion.
        </p>
        <p>
          Some records are kept longer where the law requires it — financial and
          payment records in particular. Where that applies, we minimise the
          personal data those records contain.
        </p>
      </ProseSection>

      <ProseSection title="7. Your choices">
        <p>
          You can access and correct your account details from the dashboard.
          Merchants can export or delete the customer data their store holds.
        </p>
        <p>
          Depending on where you live, you may have additional rights to access,
          correct, export or erase your information, or to object to certain
          processing. Requests can be made through our support page.
        </p>
      </ProseSection>

      <ProseSection title="8. Contact">
        <p>
          Privacy questions and requests can be raised through our{" "}
          <a
            href="/support"
            className="font-medium text-[#FF5C00] transition-opacity hover:opacity-80"
          >
            support page
          </a>
          .
        </p>
      </ProseSection>
    </PageShell>
  )
}

export default Page
