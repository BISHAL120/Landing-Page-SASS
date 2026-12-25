"use client"

import { createContext, useContext, type ReactNode } from "react"

import {
  type StorefrontData,
  type StorefrontImage,
  type StorefrontProduct,
} from "@/lib/sections/context"

/**
 * The render environment for a storefront section.
 *
 * Two contexts rather than one because they change for different reasons: the
 * data context comes from the database on every request, while the theme is a
 * presentation choice that a future merchant-branding feature will make
 * per store. Sections read the theme through `useStorefrontTheme`, so adding
 * merchant colours later touches this file and nothing in components/sections/.
 */

// ---------------------------------------------------------------------------
// Theme
// ---------------------------------------------------------------------------

export type StorefrontTheme = {
  accent: string
  accentText: string
  surface: string
  surfaceMuted: string
  border: string
  textPrimary: string
  textMuted: string
  radius: string
}

/**
 * The platform theme. Used for every storefront today.
 *
 * Kept as plain values rather than Tailwind classes so a merchant-supplied
 * colour can be applied as an inline style later without generating classes at
 * runtime, which Tailwind cannot do.
 */
export const DEFAULT_STOREFRONT_THEME: StorefrontTheme = {
  accent: "#FF5C00",
  accentText: "#FFFFFF",
  surface: "#0a0a0a",
  surfaceMuted: "#121212",
  border: "rgba(255, 255, 255, 0.10)",
  textPrimary: "#FFFFFF",
  textMuted: "rgba(255, 255, 255, 0.55)",
  radius: "0.75rem",
}

const ThemeContext = createContext<StorefrontTheme>(DEFAULT_STOREFRONT_THEME)

export function StorefrontThemeProvider({
  theme = DEFAULT_STOREFRONT_THEME,
  children,
}: {
  theme?: StorefrontTheme
  children: ReactNode
}) {
  return <ThemeContext.Provider value={theme}>{children}</ThemeContext.Provider>
}

export function useStorefrontTheme(): StorefrontTheme {
  return useContext(ThemeContext)
}

// ---------------------------------------------------------------------------
// Data
// ---------------------------------------------------------------------------

const EMPTY_DATA: StorefrontData = {
  storeName: "",
  storeSubdomain: "",
  storeCurrency: "BDT",
  hostname: "",
  settings: {
    tagline: "",
    description: "",
    contactEmail: "",
    supportUrl: "",
    seoTitle: "",
    seoDescription: "",
    whatsappNumber: "",
  },
  product: null,
  images: [],
}

const DataContext = createContext<StorefrontData>(EMPTY_DATA)

export function StorefrontDataProvider({
  data,
  children,
}: {
  data: StorefrontData
  children: ReactNode
}) {
  return <DataContext.Provider value={data}>{children}</DataContext.Provider>
}

export function useStorefrontData(): StorefrontData {
  return useContext(DataContext)
}

export type { StorefrontData, StorefrontImage, StorefrontProduct }
