import type { QueryClient } from "../db/query"

import {
  BUSINESS_TABLES,
  businessTable,
  reverseBusinessTables,
  type BusinessTable,
} from "./business-tables"

const IDENTIFIER = /^[a-z_][a-z0-9_]*$/

function ident(name: string): string {
  if (!IDENTIFIER.test(name)) {
    throw new Error(`Unsafe SQL identifier: ${name}`)
  }
  return `"${name}"`
}

function quoteTable(table: string): string {
  return `public.${ident(table)}`
}

function pkOrder(table: BusinessTable): string {
  return table.pk.map((column) => `t.${ident(column)}`).join(", ")
}

function pkList(table: BusinessTable): string {
  return table.pk.map(ident).join(", ")
}

type ColumnInfo = { source: string[]; target: string[] }

async function insertableColumns(
  client: QueryClient,
  table: string
): Promise<string[]> {
  const result = await client.query(
    `select column_name
     from information_schema.columns
     where table_schema = 'public'
       and table_name = $1
       and is_generated = 'NEVER'
     order by ordinal_position`,
    [table]
  )

  return (result.rows as Array<{ column_name: string }>).map((row) => {
    if (!IDENTIFIER.test(row.column_name)) {
      throw new Error(`Unsafe column identifier: ${row.column_name}`)
    }
    return row.column_name
  })
}

async function columnsFor(
  sourceClient: QueryClient,
  targetClient: QueryClient,
  table: string
): Promise<ColumnInfo> {
  const source = await insertableColumns(sourceClient, table)

  if (source.length === 0) {
    throw new Error(`Source table has no readable columns: ${table}`)
  }

  const target = await insertableColumns(targetClient, table)

  if (target.length === 0) {
    throw new Error(`Target table is missing from the target database: ${table}`)
  }

  const missing = source.filter((column) => !target.includes(column))
  if (missing.length > 0) {
    throw new Error(
      `Target table ${table} is missing columns: ${missing.join(", ")}`
    )
  }

  return { source, target }
}

export type CopyTableResult = {
  table: string
  rows: number
}

export async function copyBusinessRows(input: {
  sourceClient: QueryClient
  targetClient: QueryClient
  workspaceId: string
  batchSize?: number
  tables?: readonly string[]
}): Promise<CopyTableResult[]> {
  const batchSize = Math.max(1, input.batchSize ?? 500)
  const tables =
    input.tables && input.tables.length > 0
      ? input.tables.map(businessTable)
      : BUSINESS_TABLES

  const results: CopyTableResult[] = []

  for (const table of tables) {
    const { source } = await columnsFor(
      input.sourceClient,
      input.targetClient,
      table.name
    )
    const columnList = source.map(ident).join(", ")
    const updateColumns = source.filter((column) => !table.pk.includes(column))
    const conflictClause =
      updateColumns.length > 0 && !table.immutable
        ? `on conflict (${pkList(table)}) do update set ${updateColumns
            .map((column) => `${ident(column)} = excluded.${ident(column)}`)
            .join(", ")}`
        : `on conflict (${pkList(table)}) do nothing`

    let copied = 0
    let offset = 0

    while (true) {
      const rowsResult = await input.sourceClient.query(
        `select ${columnList}
         from ${quoteTable(table.name)}
         where workspace_id = $1
         order by ${table.pk.map(ident).join(", ")}
         limit $2 offset $3`,
        [input.workspaceId, batchSize, offset]
      )
      const rows = rowsResult.rows as Array<Record<string, unknown>>
      if (rows.length === 0) break

      const placeholders: string[] = []
      const params: unknown[] = []
      for (const row of rows) {
        const rowPlaceholders = source.map((column) => {
          params.push(row[column])
          return `$${params.length}`
        })
        placeholders.push(`(${rowPlaceholders.join(", ")})`)
      }

      await input.targetClient.query(
        `insert into ${quoteTable(table.name)} (${columnList})
         values ${placeholders.join(", ")}
         ${conflictClause}`,
        params
      )

      copied += rows.length
      offset += rows.length
      if (rows.length < batchSize) break
    }

    results.push({ table: table.name, rows: copied })
  }

  return results
}

async function countRows(
  client: QueryClient,
  table: string,
  workspaceId: string
): Promise<number> {
  const result = await client.query(
    `select count(*)::int as c from ${quoteTable(table)} where workspace_id = $1`,
    [workspaceId]
  )
  const row = result.rows[0] as { c: number | string } | undefined
  return Number(row?.c ?? 0)
}

async function tableHash(
  client: QueryClient,
  table: BusinessTable,
  workspaceId: string
): Promise<string> {
  // updated_at is excluded because the shared database's set_updated_at trigger
  // rewrites it on an upsert during the reverse copy; every business field is
  // still included in the checksum.
  const result = await client.query(
    `select coalesce(
       md5(string_agg((row_to_json(t)::jsonb - 'updated_at')::text, '|' order by ${pkOrder(table)})),
       ''
     ) as h
     from ${quoteTable(table.name)} t
     where t.workspace_id = $1`,
    [workspaceId]
  )
  const row = result.rows[0] as { h: string | null } | undefined
  return row?.h ?? ""
}

async function firstRow(
  client: QueryClient,
  table: BusinessTable,
  workspaceId: string
): Promise<string | null> {
  const result = await client.query(
    `select (row_to_json(t)::jsonb - 'updated_at')::text as row
     from ${quoteTable(table.name)} t
     where t.workspace_id = $1
     order by ${pkOrder(table)}
     limit 1`,
    [workspaceId]
  )
  const row = result.rows[0] as { row: string | null } | undefined
  return row?.row ?? null
}

export type TableVerification = {
  table: string
  sourceCount: number
  targetCount: number
  sourceHash: string
  targetHash: string
  spotCheckOk: boolean
  ok: boolean
}

export type CopyVerification = {
  ok: boolean
  tables: TableVerification[]
}

export async function verifyBusinessCopy(input: {
  sourceClient: QueryClient
  targetClient: QueryClient
  workspaceId: string
  tables?: readonly string[]
}): Promise<CopyVerification> {
  const tables =
    input.tables && input.tables.length > 0
      ? input.tables.map(businessTable)
      : BUSINESS_TABLES

  const verifications: TableVerification[] = []

  for (const table of tables) {
    const sourceCount = await countRows(
      input.sourceClient,
      table.name,
      input.workspaceId
    )
    const targetCount = await countRows(
      input.targetClient,
      table.name,
      input.workspaceId
    )
    const sourceHash = await tableHash(
      input.sourceClient,
      table,
      input.workspaceId
    )
    const targetHash = await tableHash(
      input.targetClient,
      table,
      input.workspaceId
    )
    const sourceSpot = await firstRow(
      input.sourceClient,
      table,
      input.workspaceId
    )
    const targetSpot = await firstRow(
      input.targetClient,
      table,
      input.workspaceId
    )

    const spotCheckOk = sourceSpot === targetSpot
    const ok =
      sourceCount === targetCount &&
      sourceHash === targetHash &&
      spotCheckOk

    verifications.push({
      table: table.name,
      sourceCount,
      targetCount,
      sourceHash,
      targetHash,
      spotCheckOk,
      ok,
    })
  }

  return {
    ok: verifications.every((entry) => entry.ok),
    tables: verifications,
  }
}

export async function purgeBusinessRows(
  client: QueryClient,
  workspaceId: string
): Promise<Record<string, number>> {
  const deleted: Record<string, number> = {}

  for (const table of reverseBusinessTables()) {
    const result = await client.query(
      `delete from ${quoteTable(table.name)} where workspace_id = $1`,
      [workspaceId]
    )
    const affected = (result as { rowCount?: number | null }).rowCount
    deleted[table.name] = affected ?? 0
  }

  return deleted
}

/**
 * Columns that must never leave in a tenant data export: encrypted courier
 * credentials (Steadfast/Pathao/RedX), conversion tokens and token hashes.
 * Copy/verify between shared and dedicated databases keep them (the tenant
 * still needs its credentials); only the read-only export strips them.
 */
const SENSITIVE_EXPORT_COLUMN = /(ciphertext|secret|password|token)/i

export function isSensitiveExportColumn(column: string): boolean {
  return SENSITIVE_EXPORT_COLUMN.test(column)
}

export async function exportBusinessRows(
  client: QueryClient,
  workspaceId: string
): Promise<Record<string, Array<Record<string, unknown>>>> {
  const exported: Record<string, Array<Record<string, unknown>>> = {}

  for (const table of BUSINESS_TABLES) {
    const result = await client.query(
      `select *
       from ${quoteTable(table.name)} t
       where t.workspace_id = $1
       order by ${pkOrder(table)}`,
      [workspaceId]
    )
    exported[table.name] = (
      result.rows as Array<Record<string, unknown>>
    ).map((row) =>
      Object.fromEntries(
        Object.entries(row).filter(
          ([column]) => !isSensitiveExportColumn(column)
        )
      )
    )
  }

  return exported
}
