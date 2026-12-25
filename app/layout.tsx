import type { Metadata, Viewport } from "next"
import { Geist_Mono, Public_Sans, Roboto } from "next/font/google"

import "./globals.css"
import { ThemeProvider } from "@/components/theme-provider"
import { Toaster } from "@/components/ui/sonner"
import { cn } from "@/lib/utils";

/**
 * The configured origin, or undefined when it is missing or malformed.
 *
 * Returning undefined rather than a fallback is deliberate: a wrong
 * `metadataBase` silently produces canonical links and social images pointing
 * at the wrong host, while a missing one is a warning Next surfaces. An
 * exception here would take down every route in the app.
 */
function configuredSiteUrl(): URL | undefined {
  const value = process.env.NEXT_PUBLIC_SITE_URL

  if (!value) {
    return undefined
  }

  try {
    return new URL(value)
  } catch {
    return undefined
  }
}

export const metadata: Metadata = {
  metadataBase: configuredSiteUrl(),
  title: {
    default: "Bikry - Build a Storefront That Sells in Bangladesh",
    template: "%s - Bikry",
  },
  description:
    "Bikry turns one product into a high-converting storefront for Bangladeshi sellers. Pick a layout, add your product, take BDT payments through UddoktaPay (bKash, Nagad, Rocket, bank) or SSLCommerz, and publish on your own domain.",
  openGraph: {
    type: "website",
    siteName: "Bikry",
    locale: "en_BD",
    title: "Bikry - Build a Storefront That Sells in Bangladesh",
    description:
      "Bikry turns one product into a high-converting storefront for Bangladeshi sellers. Pick a layout, add your product, take BDT payments through UddoktaPay or SSLCommerz, and publish on your own domain.",
    // Resolved against `metadataBase`, so a link shared from any page previews
    // as an absolute image URL — a relative one is silently dropped by most
    // scrapers. 1200x630 is what a `summary_large_image` card is laid out for;
    // declaring the dimensions means nothing has to fetch the file first.
    images: [
      {
        url: "/logo/og.png",
        width: 1200,
        height: 630,
        alt: "Bikry",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "Bikry - Build a Storefront That Sells in Bangladesh",
    description:
      "Bikry turns one product into a high-converting storefront for Bangladeshi sellers. BDT prices, local payments through UddoktaPay or SSLCommerz, and your own domain.",
    images: [{ url: "/logo/og.png", alt: "Bikry" }],
  },
}

export const viewport: Viewport = { themeColor: "#000000" }

const robotoHeading = Roboto({subsets:['latin'],variable:'--font-heading'});

const publicSans = Public_Sans({subsets:['latin'],variable:'--font-sans'})

const fontMono = Geist_Mono({
  subsets: ["latin"],
  variable: "--font-mono",
})

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode
}>) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={cn("antialiased", fontMono.variable, "font-sans", publicSans.variable, robotoHeading.variable)}
    >
      <body>
        <ThemeProvider>{children}</ThemeProvider>
        {/* Mounted once at the root: every `toast()` call in the app renders
            here. Without this the calls are silently dropped. */}
        <Toaster />
      </body>
    </html>
  )
}
