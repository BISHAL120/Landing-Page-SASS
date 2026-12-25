/**
 * Compatibility shim for the preserved legacy Supabase-era suites in
 * tests/isolation/ and tests/drills/provider-failure.ts.
 *
 * They remain as the behavioural specification, and every one exits through
 * loadTestConfig() before creating a client. Phase E2 replaced them with
 * tests/isolation-neon (PGlite + transaction-local GUC claims) and removed the
 * Supabase SDK, so this stub only keeps the legacy source type-checkable.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
export type SupabaseError = {
  message: string
  code?: string
  details?: string
  hint?: string
} | null

type ListResponse = PromiseLike<{
  data: any[]
  error: SupabaseError
  count?: number | null
}>
type SingleResponse = PromiseLike<{ data: any; error: SupabaseError }>
export type SupabaseRpcResponse = PromiseLike<{ data: any; error: SupabaseError }>

export type SupabaseQueryBuilder = ListResponse & {
  select(...args: unknown[]): SupabaseQueryBuilder
  insert(...args: unknown[]): SupabaseQueryBuilder
  update(...args: unknown[]): SupabaseQueryBuilder
  delete(...args: unknown[]): SupabaseQueryBuilder
  upsert(...args: unknown[]): SupabaseQueryBuilder
  eq(...args: unknown[]): SupabaseQueryBuilder
  neq(...args: unknown[]): SupabaseQueryBuilder
  in(...args: unknown[]): SupabaseQueryBuilder
  is(...args: unknown[]): SupabaseQueryBuilder
  gt(...args: unknown[]): SupabaseQueryBuilder
  gte(...args: unknown[]): SupabaseQueryBuilder
  lt(...args: unknown[]): SupabaseQueryBuilder
  lte(...args: unknown[]): SupabaseQueryBuilder
  like(...args: unknown[]): SupabaseQueryBuilder
  ilike(...args: unknown[]): SupabaseQueryBuilder
  order(...args: unknown[]): SupabaseQueryBuilder
  limit(...args: unknown[]): SupabaseQueryBuilder
  range(...args: unknown[]): SupabaseQueryBuilder
  not(...args: unknown[]): SupabaseQueryBuilder
  filter(...args: unknown[]): SupabaseQueryBuilder
  match(...args: unknown[]): SupabaseQueryBuilder
  contains(...args: unknown[]): SupabaseQueryBuilder
  or(...args: unknown[]): SupabaseQueryBuilder
  single(): SingleResponse
  maybeSingle(): SingleResponse
}

export type SupabaseClient = {
  from(table: string): SupabaseQueryBuilder
  rpc(name: string, args?: Record<string, unknown>): SupabaseRpcResponse
  auth: any
}

export function createClient(...args: unknown[]): SupabaseClient {
  void args
  throw new Error(
    "Legacy Supabase isolation suites are not runnable; use `pnpm test:isolation:neon`."
  )
}
