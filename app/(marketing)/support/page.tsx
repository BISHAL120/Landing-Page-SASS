import type { Metadata } from "next"
import Link from "next/link"

import { PageShell, ProseSection } from "@/components/marketing/page-shell"

export const metadata: Metadata = {
  title: "Support — LaunchLayer",
  description:
    "Get help with your LaunchLayer workspace, stores or billing.",
}

/**
 * Support email.
 *
 * Placeholder — this mailbox must be created and monitored before launch, and
 * moved to an environment variable if it should differ per environment.
 */
const SUPPORT_EMAIL = "support@launchlayer.store"

const SELF_SERVICE = [
  {
    title: "Answers to common questions",
    description:
      "Domains, payments, exports and plan limits are covered in the FAQ.",
    href: "/#faq",
    action: "Read the FAQ",
  },
  {
    title: "Compare plans",
    description: "See what each plan includes and which limits apply.",
    href: "/#pricing",
    action: "View pricing",
  },
  {
    title: "Account access",
    description: "Reset a forgotten password or resend a confirmation email.",
    href: "/forgot-password",
    action: "Reset password",
  },
]

const Page = () => {
  return (
    <PageShell
      title="Support"
      intro="Start with the answers below. If you still need a hand, email us and we'll pick it up."
    >
      <div className="rounded-xl border border-[#FF5C00]/30 bg-[#121212] p-5 sm:p-6">
        <h2 className="text-lg font-semibold tracking-tight text-white">
          Email support
        </h2>
        <p className="mt-2 text-sm leading-relaxed text-white/60">
          Include the email address on your account and, where relevant, the
          store or order you are asking about. Never send card details or
          passwords.
        </p>
        <a
          href={`mailto:${SUPPORT_EMAIL}`}
          className="mt-4 inline-flex items-center gap-2 rounded-lg bg-[#FF5C00] px-6 py-3 text-sm font-semibold text-white transition-colors hover:bg-[#FF6A1A] hover:shadow-[0_0_24px_rgba(255,92,0,0.35)]"
        >
          {SUPPORT_EMAIL}
        </a>
      </div>

      <ProseSection title="Help yourself">
        <ul className="flex flex-col gap-3">
          {SELF_SERVICE.map((item) => (
            <li
              key={item.title}
              className="rounded-xl border border-white/10 bg-[#121212] p-4"
            >
              <p className="text-sm font-medium text-white">{item.title}</p>
              <p className="mt-1 text-sm text-white/50">{item.description}</p>
              <Link
                href={item.href}
                className="mt-2 inline-block text-sm font-medium text-[#FF5C00] transition-opacity hover:opacity-80"
              >
                {item.action}
              </Link>
            </li>
          ))}
        </ul>
      </ProseSection>

      <ProseSection title="What to include">
        <p>
          The more precisely you describe the problem, the faster it can be
          resolved. Useful details include:
        </p>
        <ul className="flex list-disc flex-col gap-2 pl-5">
          <li>the workspace and store you are working in;</li>
          <li>what you expected to happen, and what happened instead;</li>
          <li>
            the approximate time it occurred, so logs can be checked against it;
          </li>
          <li>a screenshot, if the issue is visual.</li>
        </ul>
      </ProseSection>

      <ProseSection title="Security">
        <p>
          We will never ask for your password, a two-factor code, or full card
          details. If you receive a message asking for any of those, treat it as
          suspicious and report it to us.
        </p>
      </ProseSection>
    </PageShell>
  )
}

export default Page
