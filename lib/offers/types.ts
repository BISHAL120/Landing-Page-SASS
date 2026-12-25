export type CouponDiscountType = "PERCENT" | "FIXED"

export type CouponRow = {
  id: string
  workspace_id: string
  store_id: string
  code: string
  discount_type: CouponDiscountType
  percent_off: number | null
  amount_off_minor: number | null
  min_order_minor: number
  max_discount_minor: number | null
  max_redemptions: number | null
  per_phone_limit: number
  expires_at: string | null
  is_active: boolean
  created_by: string | null
  created_at: string
  updated_at: string
  redemption_count: number
}

export type Coupon = CouponRow

export type CouponWriteInput = {
  workspaceId: string
  storeId: string
  code: string
  discountType: CouponDiscountType
  percentOff: number | null
  amountOffMinor: number | null
  minOrderMinor: number
  maxDiscountMinor: number | null
  maxRedemptions: number | null
  perPhoneLimit: number
  expiresAt: string | null
  isActive: boolean
  createdBy: string
}

export type IncompleteOrderStatus = "NEW" | "RECOVERED"

export type IncompleteOrder = {
  id: string
  workspaceId: string
  storeId: string
  storeName: string
  name: string
  phone: string
  productId: string | null
  productTitle: string | null
  variantId: string | null
  variantName: string | null
  quantity: number
  status: IncompleteOrderStatus
  capturedDay: string
  recoveredOrderId: string | null
  recoveredAt: string | null
  createdAt: string
  updatedAt: string
}
