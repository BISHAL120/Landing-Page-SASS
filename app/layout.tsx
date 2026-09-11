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
    default: "LaunchLayer - Build a Storefront That Sells",
    template: "%s - LaunchLayer",
  },
  description:
    "LaunchLayer turns one product into a high-converting storefront. Pick a layout, add your product, and publish on your own domain.",
  openGraph: {
    type: "website",
    siteName: "LaunchLayer",
    title: "LaunchLayer - Build a Storefront That Sells",
    description:
      "LaunchLayer turns one product into a high-converting storefront. Pick a layout, add your product, and publish on your own domain.",
  },
  twitter: { card: "summary_large_image" },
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
