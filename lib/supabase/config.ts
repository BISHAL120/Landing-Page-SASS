const url = process.env.NEXT_PUBLIC_SUPABASE_URL

const publishableKey =
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ??
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY

if (!url) {
  throw new Error(
    "NEXT_PUBLIC_SUPABASE_URL is not set. Copy .env.example to .env.local and fill it in."
  )
}

if (!publishableKey) {
  throw new Error(
    "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY is not set. Copy .env.example to .env.local and fill it in."
  )
}

export const supabaseConfig = {
  url,
  publishableKey,
} as const
