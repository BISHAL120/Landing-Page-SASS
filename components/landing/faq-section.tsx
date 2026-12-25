import Link from "next/link"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  BubbleChatQuestionIcon,
  HeadsetIcon,
  MinusSignIcon,
  PlusSignIcon,
} from "@hugeicons/core-free-icons"

import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion"

const FAQ_ITEMS = [
  {
    question: "Is Bikry built for Bangladeshi sellers?",
    answer:
      "Yes. Bikry is focused on Bangladesh: plans and stores are priced in BDT (৳), checkouts take local payments through UddoktaPay (bKash, Nagad, Rocket and bank) or SSLCommerz (cards, bank and mobile banking), and delivery is arranged by each merchant.",
  },
  {
    question: "Which currency are prices in?",
    answer:
      "All store and plan prices are in Bangladeshi Taka (BDT, ৳). Other currencies are not supported at launch.",
  },
  {
    question: "Can I use my own domain?",
    answer:
      "Yes. Premium stores can connect a verified custom domain while keeping their Bikry subdomain.",
  },
  {
    question: "Do I need coding skills?",
    answer:
      "No. Bikry is fully no-code. You can build, publish, and manage a high-converting storefront entirely through drag-and-drop sections and simple settings.",
  },
  {
    question: "Which payment methods are supported?",
    answer:
      "Store checkouts integrate with UddoktaPay (bKash, Nagad, Rocket and bank payments) and SSLCommerz (cards, bank and mobile banking). Which options a checkout shows depends on the providers enabled for the deployment.",
  },
  {
    question: "Can I manage orders and customers?",
    answer:
      "Yes. Orders, payment status and customer details are available from your dashboard, with fulfilment controls for paid orders.",
  },
  {
    question: "Is there a transaction fee?",
    answer:
      "Bikry does not add a per-order transaction fee on any plan, including Free. Payment providers may charge their own processing fees.",
  },
]

function BackgroundArc() {
  return (
    <svg
      aria-hidden
      viewBox="0 0 1600 600"
      preserveAspectRatio="none"
      className="pointer-events-none absolute -bottom-24 -left-40 -z-10 h-[340px] w-[900px] opacity-60"
    >
      <defs>
        <filter id="faq-arc-glow" x="-20%" y="-200%" width="140%" height="500%">
          <feGaussianBlur stdDeviation="16" result="blur" />
        </filter>
      </defs>
      <path
        d="M-50 500 C 300 300, 550 260, 850 260 C 1150 260, 1400 350, 1700 500"
        stroke="#FF5C00"
        strokeWidth="30"
        fill="none"
        filter="url(#faq-arc-glow)"
        opacity="0.6"
      />
      <path
        d="M-50 500 C 300 300, 550 260, 850 260 C 1150 260, 1400 350, 1700 500"
        stroke="#FF5C00"
        strokeWidth=".5"
        fill="none"
        opacity="0.4"
      />
    </svg>
  )
}

function FaqHeader() {
  return (
    <div>
      <span className="flex size-12 items-center justify-center rounded-xl bg-[#FF5C00] shadow-[0_0_30px_rgba(255,92,0,0.4)]">
        <HugeiconsIcon
          icon={BubbleChatQuestionIcon}
          className="size-6 text-white"
          strokeWidth={2}
        />
      </span>
      <p className="mt-5 text-xs font-semibold uppercase tracking-[0.2em] text-[#FF5C00]">
        Frequently Asked Questions
      </p>
      <h2
        id="faq-heading"
        className="mt-3 text-3xl font-semibold tracking-tight text-white sm:text-4xl lg:text-5xl"
      >
        Everything You Need to Know
      </h2>
      <p className="mt-4 max-w-md text-base text-pretty text-white/60 sm:text-lg">
        Quick answers to the most common questions about Bikry.
      </p>

      {/* Contact Support — thin orange border + middle-origin glow */}
      <div className="relative mt-8 inline-block">
        <div
          aria-hidden="true"
          className="absolute -inset-1 rounded-xl bg-gradient-to-r from-transparent via-[#FF5C00]/60 to-transparent blur-md"
        />
        <Link
          href="/support"
          className="relative inline-flex items-center gap-2 rounded-xl border border-[#FF5C00] bg-black/60 px-6 py-3 text-sm font-semibold text-white transition-colors hover:bg-[#FF5C00]/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FF5C00]"
        >
          <HugeiconsIcon icon={HeadsetIcon} className="size-4 text-[#FF5C00]" strokeWidth={2} />
          Contact Support
        </Link>
      </div>
    </div>
  )
}

function FaqAccordion() {
  return (
    <Accordion type="single" collapsible defaultValue="0" className="space-y-4">
      {FAQ_ITEMS.map((item, index) => (
        <AccordionItem
          key={item.question}
          value={String(index)}
          className="group overflow-hidden rounded-2xl border border-white/10 bg-[#121212] transition-colors data-[state=open]:border-transparent data-[state=open]:bg-gradient-to-b data-[state=open]:from-[#FF5C00] data-[state=open]:via-[#FF5C00]/25 data-[state=open]:to-[#FF5C00] data-[state=open]:p-px"
        >
          {/* Inner card sits on top of the 1px gradient ring */}
          <div className="flex h-full flex-col overflow-hidden rounded-[15px] bg-[#121212]">
            <AccordionTrigger className="gap-4 px-5 py-5 text-left text-base font-semibold text-white hover:no-underline sm:text-lg **:data-[slot=accordion-trigger-icon]:hidden">
              <span>{item.question}</span>
              <span className="flex shrink-0 items-center justify-center">
                <HugeiconsIcon
                  icon={PlusSignIcon}
                  strokeWidth={2}
                  className="size-5 text-[#FF5C00] group-aria-expanded/accordion-trigger:hidden"
                />
                <HugeiconsIcon
                  icon={MinusSignIcon}
                  strokeWidth={2}
                  className="hidden size-5 text-[#FF5C00] group-aria-expanded/accordion-trigger:inline"
                />
              </span>
            </AccordionTrigger>
            <AccordionContent className="px-5 pb-5 text-sm leading-relaxed text-white/60 sm:text-base">
              {item.answer}
            </AccordionContent>
          </div>
        </AccordionItem>
      ))}
    </Accordion>
  )
}

export function FaqSection() {
  return (
    <section
      id="faq"
      aria-labelledby="faq-heading"
      className="relative isolate overflow-hidden bg-black px-5 py-16 sm:px-8 lg:px-12 lg:py-24"
    >
      <BackgroundArc />

      <div className="relative mx-auto max-w-[1440px]">
        <div className="grid gap-12 lg:grid-cols-[1fr_1.4fr] lg:gap-16">
          {/* Header — centered on mobile, left column on desktop */}
          <div className="mx-auto max-w-xl text-center lg:mx-0 lg:max-w-none lg:self-start lg:text-left">
            <FaqHeader />
          </div>

          {/* Accordion */}
          <div className="w-full">
            <FaqAccordion />
          </div>
        </div>
      </div>
    </section>
  )
}
