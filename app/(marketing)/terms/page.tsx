import type { Metadata } from "next"

import {
  DraftNotice,
  PageShell,
  ProseSection,
} from "@/components/marketing/page-shell"

export const metadata: Metadata = {
  title: "Terms of Service — LaunchLayer",
  description:
    "The terms that govern your use of LaunchLayer, including plans, limits and acceptable use.",
}

const Page = () => {
  return (
    <PageShell
      title="Terms of Service"
      intro="These terms govern your use of LaunchLayer. By creating an account you agree to them."
      updated="11 September 2026"
    >
      <DraftNotice />

      <ProseSection title="1. Your account">
        <p>
          You must provide accurate information when you register and keep your
          credentials secure. You are responsible for activity that happens
          under your account.
        </p>
        <p>
          You must confirm your email address before you can use the dashboard.
          We may suspend an account that we reasonably believe is being used
          fraudulently or in breach of these terms.
        </p>
      </ProseSection>

      <ProseSection title="2. Workspaces and stores">
        <p>
          A workspace is the unit of ownership for your stores, team, content
          and billing. You may be the owner of a workspace, or a member invited
          to it by an owner or administrator.
        </p>
        <p>
          You are responsible for the products you sell, the claims you make,
          and your compliance with the consumer, tax and privacy laws that apply
          to your business.
        </p>
      </ProseSection>

      <ProseSection title="3. Plans, limits and billing">
        <p>
          Paid plans are billed in advance on a recurring basis. Each plan
          carries limits on resources such as the number of stores, monthly
          orders, team members and storage.
        </p>
        <p>
          When a limit is reached, we may refuse the operation that would exceed
          it. We do not delete your existing content because a limit was
          reached.
        </p>
        <p>
          If a subscription lapses, your dashboard access is restricted. Your
          published stores, orders and customer data are retained, and
          restoring payment restores access.
        </p>
        <p>
          Fees are exclusive of taxes unless stated otherwise. Except where the
          law requires, payments are non-refundable.
        </p>
      </ProseSection>

      <ProseSection title="4. Acceptable use">
        <p>You agree not to use LaunchLayer to:</p>
        <ul className="flex list-disc flex-col gap-2 pl-5">
          <li>sell products or services that are unlawful in your market;</li>
          <li>
            publish content that infringes someone else&rsquo;s rights or
            misleads buyers;
          </li>
          <li>
            attempt to access another workspace&rsquo;s data, or otherwise
            interfere with the service or its security;
          </li>
          <li>
            send unsolicited bulk messages through any notification feature.
          </li>
        </ul>
      </ProseSection>

      <ProseSection title="5. Your content">
        <p>
          You keep ownership of the content you upload. You grant us the licence
          we need to host, process and display it in order to operate the
          service, including delivering your published storefronts.
        </p>
        <p>
          You are responsible for holding the rights to the images, text and
          trademarks you use.
        </p>
      </ProseSection>

      <ProseSection title="6. Our service">
        <p>
          We work to keep LaunchLayer available, but we do not promise
          uninterrupted service. We may change or withdraw features, and we may
          perform maintenance that causes temporary downtime.
        </p>
        <p>
          We may suspend or terminate an account that materially breaches these
          terms. Where practical, we will give notice and an opportunity to
          export your data.
        </p>
      </ProseSection>

      <ProseSection title="7. Changes to these terms">
        <p>
          We may update these terms as the product changes. If a change is
          material we will notify you before it takes effect, and continuing to
          use the service means you accept the updated terms.
        </p>
      </ProseSection>

      <ProseSection title="8. Contact">
        <p>
          Questions about these terms can be raised through our{" "}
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
