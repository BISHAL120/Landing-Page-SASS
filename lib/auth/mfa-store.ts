import { query, queryOne, type QueryClient } from "../db/query"
import type { TotpFactorRecord } from "./service"

/**
 * Postgres access for authenticator management.
 *
 * Kept beside the B1 AuthStore rather than added to its interface so the
 * existing auth core and its fake store keep their shape. Actions compose
 * `createPgAuthStore(client)` with `createPgMfaStore(client)` in one service
 * transaction, so factor ownership checks and the session lookup share a
 * consistent view.
 */

export interface MfaStore {
  listTotpFactors(userId: string): Promise<TotpFactorRecord[]>
  createTotpFactor(input: {
    userId: string
    secretEncrypted: string
    createdAt: Date
  }): Promise<TotpFactorRecord>
  findTotpFactorById(
    userId: string,
    factorId: string
  ): Promise<TotpFactorRecord | null>
  markTotpFactorVerified(
    userId: string,
    factorId: string,
    verifiedAt: Date
  ): Promise<boolean>
  deleteTotpFactor(userId: string, factorId: string): Promise<boolean>
  deleteUnverifiedTotpFactors(userId: string): Promise<number>
}

type TotpFactorRow = {
  id: string
  user_id: string
  secret_encrypted: string
  verified_at: Date | string | null
  last_used_step: string | number | null
  created_at: Date | string
}

const FACTOR_COLUMNS = `
  id, user_id, secret_encrypted, verified_at, last_used_step, created_at
`

function toDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value)
}

function mapFactor(row: TotpFactorRow): TotpFactorRecord {
  return {
    id: row.id,
    userId: row.user_id,
    secretEncrypted: row.secret_encrypted,
    verifiedAt: row.verified_at === null ? null : toDate(row.verified_at),
    lastUsedStep:
      row.last_used_step === null ? null : Number(row.last_used_step),
    createdAt: toDate(row.created_at),
  }
}

export function createPgMfaStore(client: QueryClient): MfaStore {
  return {
    async listTotpFactors(userId) {
      const rows = await query<TotpFactorRow>(
        client,
        `select ${FACTOR_COLUMNS}
         from public.auth_totp_factors
         where user_id = $1
         order by created_at desc`,
        [userId]
      )

      return rows.map(mapFactor)
    },

    async createTotpFactor(input) {
      const row = await queryOne<TotpFactorRow>(
        client,
        `insert into public.auth_totp_factors (user_id, secret_encrypted, created_at)
         values ($1, $2, $3)
         returning ${FACTOR_COLUMNS}`,
        [input.userId, input.secretEncrypted, input.createdAt]
      )

      if (!row) {
        throw new Error("TOTP factor insert returned no row.")
      }

      return mapFactor(row)
    },

    async findTotpFactorById(userId, factorId) {
      const row = await queryOne<TotpFactorRow>(
        client,
        `select ${FACTOR_COLUMNS}
         from public.auth_totp_factors
         where id = $1 and user_id = $2`,
        [factorId, userId]
      )

      return row ? mapFactor(row) : null
    },

    async markTotpFactorVerified(userId, factorId, verifiedAt) {
      const rows = await query<{ id: string }>(
        client,
        `update public.auth_totp_factors
         set verified_at = $3
         where id = $1 and user_id = $2 and verified_at is null
         returning id`,
        [factorId, userId, verifiedAt]
      )

      return rows.length > 0
    },

    async deleteTotpFactor(userId, factorId) {
      const rows = await query<{ id: string }>(
        client,
        `delete from public.auth_totp_factors
         where id = $1 and user_id = $2
         returning id`,
        [factorId, userId]
      )

      return rows.length > 0
    },

    async deleteUnverifiedTotpFactors(userId) {
      const rows = await query<{ id: string }>(
        client,
        `delete from public.auth_totp_factors
         where user_id = $1 and verified_at is null
         returning id`,
        [userId]
      )

      return rows.length
    },
  }
}
