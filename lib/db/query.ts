/**
 * The slice of a pg client these helpers use. `PoolClient` satisfies it, and a
 * unit test can pass a fake without opening a connection.
 */
export type QueryClient = {
  query(text: string, values?: unknown[]): Promise<{ rows: unknown[] }>
}

/** Function identifiers cannot be bound as query parameters. */
const IDENTIFIER = /^[a-z_][a-z0-9_]*$/

/**
 * Runs a query and returns its rows typed by the caller.
 *
 * No ORM yet: the generic type is the caller's contract with the schema. Values
 * always go through the driver's bind parameters, never into `text`.
 */
export async function query<T>(
  client: QueryClient,
  text: string,
  params: unknown[] = []
): Promise<T[]> {
  const result = await client.query(text, params)
  return result.rows as T[]
}

/**
 * Query returning at most one row. `null` when none matched; more than one is a
 * bug in the query or its uniqueness assumption, so it throws rather than
 * silently picking a row.
 */
export async function queryOne<T>(
  client: QueryClient,
  text: string,
  params: unknown[] = []
): Promise<T | null> {
  const rows = await query<T>(client, text, params)

  if (rows.length > 1) {
    throw new Error(
      `queryOne expected at most one row but received ${rows.length}.`
    )
  }

  return rows[0] ?? null
}

/**
 * Calls a Postgres function as `SELECT * FROM fn($1, ...)`.
 *
 * A function name is an identifier, not a value: Postgres cannot bind it as a
 * parameter. The allow-list pattern is therefore the security boundary - it
 * admits only lowercase unquoted identifiers, so a name that could close the
 * identifier position, add a statement, or reach another schema is refused
 * before any SQL is built.
 */
export async function rpc<T>(
  client: QueryClient,
  fnName: string,
  params: unknown[] = []
): Promise<T[]> {
  if (!IDENTIFIER.test(fnName)) {
    throw new Error(
      "Invalid SQL function name. Expected a lowercase identifier matching " +
        "/^[a-z_][a-z0-9_]*$/."
    )
  }

  const placeholders = params.map((_, index) => `$${index + 1}`).join(", ")
  return query<T>(client, `SELECT * FROM ${fnName}(${placeholders})`, params)
}

/**
 * Calls a function expected to return a single composite row, such as a
 * function declared `RETURNS public.orders`. More than one row is treated as a
 * bug for the same reason as `queryOne`.
 */
export async function rpcOne<T>(
  client: QueryClient,
  fnName: string,
  params: unknown[] = []
): Promise<T | null> {
  const rows = await rpc<T>(client, fnName, params)

  if (rows.length > 1) {
    throw new Error(
      `rpcOne expected at most one row but received ${rows.length}.`
    )
  }

  return rows[0] ?? null
}

/**
 * Calls a scalar-returning function. PostgREST unwrapped these directly in the
 * Supabase client; `SELECT * FROM fn()` returns a one-column row, so the first
 * column is the scalar value.
 */
export async function rpcScalar<T>(
  client: QueryClient,
  fnName: string,
  params: unknown[] = []
): Promise<T | null> {
  const rows = await rpc<Record<string, unknown>>(client, fnName, params)
  const row = rows[0]

  if (!row) {
    return null
  }

  const values = Object.values(row)
  return (values.length > 0 ? values[0] : null) as T | null
}
