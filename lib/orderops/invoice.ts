export const INVOICE_LABELS = {
  invoice: { en: "Invoice", bn: "ইনভয়েস" },
  packingLabel: { en: "Packing label", bn: "প্যাকিং লেবেল" },
  order: { en: "Order", bn: "অর্ডার" },
  date: { en: "Date", bn: "তারিখ" },
  billTo: { en: "Bill to", bn: "গ্রাহক" },
  phone: { en: "Phone", bn: "ফোন" },
  item: { en: "Item", bn: "পণ্য" },
  quantity: { en: "Qty", bn: "পরিমাণ" },
  unitPrice: { en: "Unit price", bn: "একক দাম" },
  lineTotal: { en: "Total", bn: "মোট" },
  subtotal: { en: "Subtotal", bn: "উপমোট" },
  discount: { en: "Discount", bn: "ছাড়" },
  grandTotal: { en: "Total", bn: "সর্বমোট" },
  codDue: { en: "COD Due", bn: "ক্যাশ অন ডেলিভারি বাকি" },
  cashOnDelivery: { en: "Cash on Delivery", bn: "ক্যাশ অন ডেলিভারি" },
  amountToCollect: {
    en: "Amount to collect on delivery",
    bn: "ডেলিভারির সময় সংগ্রহের টাকা",
  },
  thankYou: { en: "Thank you for your order", bn: "অর্ডারের জন্য ধন্যবাদ" },
  deliverTo: { en: "Deliver to", bn: "ডেলিভারি ঠিকানা" },
  storeContact: { en: "Store contact", bn: "স্টোর যোগাযোগ" },
} as const

export const BANGLA_FONT_STACK =
  '"Noto Sans Bengali", "Hind Siliguri", "SolaimanLipi", Arial, sans-serif'

export type InvoiceOrderModel = {
  publicId: string
  status: string
  currency: string
  subtotalMinor: number
  discountMinor: number
  couponCode: string | null
  totalMinor: number
  paidAt: string | null
  createdAt: string
  customerName: string | null
  customerPhone: string | null
  customerEmail: string
  customerNotes: string | null
}

export type InvoiceItemModel = {
  id: string
  title: string
  variantLabel: string | null
  quantity: number
  unitPriceMinor: number
  lineTotalMinor: number
  currency: string
}

export type InvoiceStoreModel = {
  id: string
  name: string
  subdomain: string
  contactEmail: string | null
  supportUrl: string | null
  branding: unknown
}

export type InvoiceDocumentModel = {
  order: InvoiceOrderModel
  items: readonly InvoiceItemModel[]
  store: InvoiceStoreModel
  codDueMinor: number
  totalMinor: number
  itemCount: number
  invoiceNumber: string
  bilingualLabels: typeof INVOICE_LABELS
}

/**
 * COD is the merchant-facing amount to collect on delivery. Even when an order
 * was paid online, the printed document still shows the order value so a
 * courier and merchant can reconcile the same figure.
 */
export function codDueMinor(totalMinor: number): number {
  return Math.max(0, Math.trunc(totalMinor))
}

export function buildInvoiceDocumentModel(input: {
  order: InvoiceOrderModel
  items: readonly InvoiceItemModel[]
  store: InvoiceStoreModel
}): InvoiceDocumentModel {
  const itemCount = input.items.reduce(
    (sum, item) => sum + item.quantity,
    0
  )

  return {
    order: input.order,
    items: input.items,
    store: input.store,
    codDueMinor: codDueMinor(input.order.totalMinor),
    totalMinor: input.order.totalMinor,
    itemCount,
    invoiceNumber: input.order.publicId,
    bilingualLabels: INVOICE_LABELS,
  }
}

export function extractBrandingColor(
  branding: unknown,
  key: string,
  fallback: string
): string {
  if (
    branding &&
    typeof branding === "object" &&
    key in branding &&
    typeof (branding as Record<string, unknown>)[key] === "string"
  ) {
    const value = (branding as Record<string, unknown>)[key] as string

    if (/^#[0-9a-fA-F]{3,8}$/.test(value)) {
      return value
    }
  }

  return fallback
}
