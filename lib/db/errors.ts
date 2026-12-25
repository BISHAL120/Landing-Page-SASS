/**
 * Postgres errors arrive by exception in `pg` (and PGlite), whereas the Supabase
 * client returned `{ code, message }` in a result object. These helpers keep the
 * SQLSTATE and message shape the domain code branches on.
 */
export type DatabaseErrorInfo = {
  code?: string
  message: string
}

export function databaseError(error: unknown): DatabaseErrorInfo {
  if (error && typeof error === "object") {
    const record = error as { code?: unknown; message?: unknown }

    return {
      code: typeof record.code === "string" ? record.code : undefined,
      message:
        typeof record.message === "string"
          ? record.message
          : "Unknown database error",
    }
  }

  return { message: String(error) }
}

/** A synthetic Postgres-shaped error for domain guards outside SQL. */
export class DatabaseGuardError extends Error {
  code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = "DatabaseGuardError"
    this.code = code
  }
}
