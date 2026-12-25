import { databaseError } from "@/lib/db/errors"
import { query, queryOne, type QueryClient } from "@/lib/db/query"
import {
  toIsoString,
  toIsoStringOrNull,
  toNumberOrNull,
} from "@/lib/db/values"

import type {
  CouponRow,
  CouponWriteInput,
  IncompleteOrder,
  IncompleteOrderStatus,
} from "./types"

type Json = Record<string, unknown>

type CouponFields = {
  code: string
  discountType: CouponWriteInput["discountType"]
  percentOff: number | null
  amountOffMinor: number | null
  minOrderMinor: number
  maxDiscountMinor: number | null
  maxRedemptions: number | null
  perPhoneLimit: number
  expiresAt: string | null
  isActive: boolean
}

function mapCouponRow(row: Json): CouponRow {
  return {
    id: row.id as string,
    workspace_id: row.workspace_id as string,
    store_id: row.store_id as string,
    code: row.code as string,
    discount_type: row.discount_type as CouponRow["discount_type"],
    percent_off: row.percent_off === null ? null : Number(row.percent_off),
    amount_off_minor:
      row.amount_off_minor === null ? null : Number(row.amount_off_minor),
    min_order_minor: Number(row.min_order_minor ?? 0),
    max_discount_minor:
      row.max_discount_minor === null ? null : Number(row.max_discount_minor),
    max_redemptions:
      row.max_redemptions === null ? null : Number(row.max_redemptions),
    per_phone_limit: Number(row.per_phone_limit ?? 1),
    expires_at: toIsoStringOrNull(row.expires_at),
    is_active: row.is_active === true,
    created_by: (row.created_by as string | null) ?? null,
    created_at: toIsoString(row.created_at),
    updated_at: toIsoString(row.updated_at),
    redemption_count: toNumberOrNull(row.redemption_count) ?? 0,
  }
}

export async function listCouponsFromDb(
  client: QueryClient,
  workspaceId: string,
  storeId: string
): Promise<CouponRow[]> {
  const rows = await query<Json>(
    client,
    `select c.*,
            (select count(*)::int
               from public.coupon_redemptions r
              where r.coupon_id = c.id) as redemption_count
     from public.store_coupons c
     where c.workspace_id = $1 and c.store_id = $2
     order by c.created_at desc, c.id desc`,
    [workspaceId, storeId]
  )

  return rows.map(mapCouponRow)
}

export type CouponMutationResult =
  | { ok: true; id: string }
  | { ok: false; code?: string; message: string }

export async function createCouponFromDb(
  client: QueryClient,
  input: CouponWriteInput
): Promise<CouponMutationResult> {
  try {
    const row = await queryOne<{ id: string }>(
      client,
      `insert into public.store_coupons (
         workspace_id, store_id, code, discount_type,
         percent_off, amount_off_minor, min_order_minor, max_discount_minor,
         max_redemptions, per_phone_limit, expires_at, is_active, created_by
       )
       values ($1, $2, $3, $4::public.coupon_discount_type, $5, $6, $7, $8,
               $9, $10, $11, $12, $13)
       returning id::text as id`,
      [
        input.workspaceId,
        input.storeId,
        input.code,
        input.discountType,
        input.percentOff,
        input.amountOffMinor,
        input.minOrderMinor,
        input.maxDiscountMinor,
        input.maxRedemptions,
        input.perPhoneLimit,
        input.expiresAt,
        input.isActive,
        input.createdBy,
      ]
    )

    if (!row) {
      return { ok: false, message: "No coupon was created" }
    }

    return { ok: true, id: row.id }
  } catch (error) {
    const info = databaseError(error)
    return { ok: false, code: info.code, message: info.message }
  }
}

export async function updateCouponFromDb(
  client: QueryClient,
  workspaceId: string,
  storeId: string,
  couponId: string,
  input: CouponFields
): Promise<CouponMutationResult> {
  try {
    const row = await queryOne<{ id: string }>(
      client,
      `update public.store_coupons
       set code = $4,
           discount_type = $5::public.coupon_discount_type,
           percent_off = $6,
           amount_off_minor = $7,
           min_order_minor = $8,
           max_discount_minor = $9,
           max_redemptions = $10,
           per_phone_limit = $11,
           expires_at = $12,
           is_active = $13,
           updated_at = now()
       where workspace_id = $1 and store_id = $2 and id = $3
       returning id::text as id`,
      [
        workspaceId,
        storeId,
        couponId,
        input.code,
        input.discountType,
        input.percentOff,
        input.amountOffMinor,
        input.minOrderMinor,
        input.maxDiscountMinor,
        input.maxRedemptions,
        input.perPhoneLimit,
        input.expiresAt,
        input.isActive,
      ]
    )

    if (!row) {
      return { ok: false, code: "P4040", message: "Coupon not found" }
    }

    return { ok: true, id: row.id }
  } catch (error) {
    const info = databaseError(error)
    return { ok: false, code: info.code, message: info.message }
  }
}

export async function setCouponActiveFromDb(
  client: QueryClient,
  workspaceId: string,
  storeId: string,
  couponId: string,
  isActive: boolean
): Promise<CouponMutationResult> {
  try {
    const row = await queryOne<{ id: string }>(
      client,
      `update public.store_coupons
       set is_active = $4, updated_at = now()
       where workspace_id = $1 and store_id = $2 and id = $3
       returning id::text as id`,
      [workspaceId, storeId, couponId, isActive]
    )

    if (!row) {
      return { ok: false, code: "P4040", message: "Coupon not found" }
    }

    return { ok: true, id: row.id }
  } catch (error) {
    const info = databaseError(error)
    return { ok: false, code: info.code, message: info.message }
  }
}

export async function deleteCouponFromDb(
  client: QueryClient,
  workspaceId: string,
  storeId: string,
  couponId: string
): Promise<CouponMutationResult> {
  try {
    const row = await queryOne<{ id: string }>(
      client,
      `delete from public.store_coupons
       where workspace_id = $1 and store_id = $2 and id = $3
       returning id::text as id`,
      [workspaceId, storeId, couponId]
    )

    if (!row) {
      return { ok: false, code: "P4040", message: "Coupon not found" }
    }

    return { ok: true, id: row.id }
  } catch (error) {
    const info = databaseError(error)
    return { ok: false, code: info.code, message: info.message }
  }
}

type IncompleteOrderRow = {
  id: string
  workspace_id: string
  store_id: string
  store_name: string | null
  name: string
  phone: string
  product_id: string | null
  product_title: string | null
  variant_id: string | null
  variant_name: string | null
  quantity: number
  status: IncompleteOrderStatus
  captured_day: unknown
  recovered_order_id: string | null
  recovered_at: unknown
  created_at: unknown
  updated_at: unknown
}

function mapIncompleteOrderRow(row: IncompleteOrderRow): IncompleteOrder {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    storeId: row.store_id,
    storeName: row.store_name ?? "",
    name: row.name,
    phone: row.phone,
    productId: row.product_id,
    productTitle: row.product_title,
    variantId: row.variant_id,
    variantName: row.variant_name,
    quantity: Number(row.quantity ?? 1),
    status: row.status,
    capturedDay:
      typeof row.captured_day === "string"
        ? row.captured_day.slice(0, 10)
        : toIsoString(row.captured_day).slice(0, 10),
    recoveredOrderId: row.recovered_order_id,
    recoveredAt: toIsoStringOrNull(row.recovered_at),
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at),
  }
}

export async function listIncompleteOrdersFromDb(
  client: QueryClient,
  workspaceId: string,
  options: { status?: IncompleteOrderStatus; limit?: number } = {}
): Promise<IncompleteOrder[]> {
  try {
    const limit = Math.min(Math.max(options.limit ?? 100, 1), 200)
    const params: unknown[] = [workspaceId, limit]
    const statusFilter = options.status ? "and io.status = $3" : ""

    if (options.status) {
      params.push(options.status)
    }

    const rows = await query<IncompleteOrderRow>(
      client,
      `select io.id::text as id, io.workspace_id::text as workspace_id,
              io.store_id::text as store_id, s.name as store_name,
              io.name, io.phone,
              io.product_id::text as product_id, p.title as product_title,
              io.variant_id::text as variant_id, pv.name as variant_name,
              io.quantity, io.status::text as status, io.captured_day,
              io.recovered_order_id::text as recovered_order_id,
              io.recovered_at, io.created_at, io.updated_at
       from public.incomplete_orders io
       join public.stores s
         on s.id = io.store_id and s.workspace_id = io.workspace_id
       left join public.products p on p.id = io.product_id
       left join public.product_variants pv on pv.id = io.variant_id
       where io.workspace_id = $1 ${statusFilter}
       order by io.created_at desc, io.id desc
       limit $2`,
      params
    )

    return rows.map(mapIncompleteOrderRow)
  } catch {
    return []
  }
}

export async function recordIncompleteOrderFromDb(
  client: QueryClient,
  input: {
    workspaceId: string
    storeId: string
    name: string
    phone: string
    variantId: string | null
    quantity: number
  }
): Promise<{ id: string } | null> {
  let productId: string | null = null
  let variantId: string | null = null

  if (input.variantId) {
    const variant = await queryOne<{ id: string; product_id: string }>(
      client,
      `select v.id::text as id, v.product_id::text as product_id
       from public.product_variants v
       join public.products p
         on p.id = v.product_id and p.workspace_id = v.workspace_id
       where v.id = $1
         and v.workspace_id = $2
         and p.store_id = $3`,
      [input.variantId, input.workspaceId, input.storeId]
    )

    if (variant) {
      variantId = variant.id
      productId = variant.product_id
    }
  }

  if (!productId) {
    const product = await queryOne<{ id: string }>(
      client,
      `select id::text as id
       from public.products
       where workspace_id = $1 and store_id = $2
       order by created_at asc, id asc
       limit 1`,
      [input.workspaceId, input.storeId]
    )

    productId = product?.id ?? null
  }

  const row = await queryOne<{ id: string }>(
    client,
    `insert into public.incomplete_orders as io (
       workspace_id, store_id, name, phone, product_id, variant_id, quantity
     )
     values ($1, $2, $3, $4, $5, $6, $7)
     on conflict (store_id, phone, captured_day) do update
       set name = excluded.name,
           product_id = coalesce(excluded.product_id, io.product_id),
           variant_id = coalesce(excluded.variant_id, io.variant_id),
           quantity = excluded.quantity,
           updated_at = now()
     returning id::text as id`,
    [
      input.workspaceId,
      input.storeId,
      input.name,
      input.phone,
      productId,
      variantId,
      input.quantity,
    ]
  )

  return row ?? null
}

export type IncompleteOrderUpdateResult =
  | { ok: true }
  | { ok: false; reason: "not_found" | "error" }

export async function setIncompleteOrderStatusFromDb(
  client: QueryClient,
  workspaceId: string,
  incompleteOrderId: string,
  status: IncompleteOrderStatus
): Promise<IncompleteOrderUpdateResult> {
  try {
    const row = await queryOne<{ id: string }>(
      client,
      `update public.incomplete_orders
       set status = $3::public.incomplete_order_status,
           recovered_at = case when $3 = 'RECOVERED' then now() else null end,
           updated_at = now()
       where workspace_id = $1 and id = $2
       returning id::text as id`,
      [workspaceId, incompleteOrderId, status]
    )

    return row ? { ok: true } : { ok: false, reason: "not_found" }
  } catch {
    return { ok: false, reason: "error" }
  }
}
