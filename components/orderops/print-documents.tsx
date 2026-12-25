import { PrintButton } from "@/components/orderops/print-button"
import { formatDate } from "@/lib/format"
import {
  BANGLA_FONT_STACK,
  extractBrandingColor,
  INVOICE_LABELS,
  buildInvoiceDocumentModel,
} from "@/lib/orderops/invoice"
import type { PrintOrderData } from "@/lib/orderops/types"
import { formatPrice } from "@/lib/stores/schema"

function DocLabel({
  label,
}: {
  label: { en: string; bn: string }
}) {
  return (
    <span className="inline-flex flex-wrap items-baseline gap-1">
      <span>{label.en}</span>
      <span lang="bn" style={{ fontFamily: BANGLA_FONT_STACK }}>
        {label.bn}
      </span>
    </span>
  )
}

function PrintToolbar() {
  return (
    <div className="no-print mb-4 flex flex-wrap items-center gap-2">
      <PrintButton />
    </div>
  )
}

function PrintStyle({ pageSize }: { pageSize: "A4" | "A6" }) {
  return (
    <style>{`
      @page { size: ${pageSize}; margin: ${pageSize === "A4" ? "12mm" : "6mm"}; }
      @media print {
        html, body { background: #fff !important; color: #000 !important; }
        .no-print { display: none !important; }
        .orderops-doc { box-shadow: none !important; margin: 0 !important; max-width: none !important; }
      }
    `}</style>
  )
}

export function InvoiceDocument({ data }: { data: PrintOrderData }) {
  const model = buildInvoiceDocumentModel(data)
  const brand = extractBrandingColor(data.store.branding, "primaryColor", "#111827")
  const labels = INVOICE_LABELS

  return (
    <div
      className="orderops-doc mx-auto max-w-[210mm] bg-white p-6 text-black"
      style={{ fontFamily: `Arial, sans-serif` }}
    >
      <PrintStyle pageSize="A4" />
      <PrintToolbar />

      <header
        className="flex flex-wrap items-start justify-between gap-4 border-b-2 pb-4"
        style={{ borderColor: brand }}
      >
        <div>
          <h1 className="text-2xl font-bold" style={{ color: brand }}>
            {data.store.name}
          </h1>
          {data.store.subdomain && (
            <p className="text-xs text-neutral-600">{data.store.subdomain}</p>
          )}
          {(data.store.contactEmail || data.store.supportUrl) && (
            <div className="mt-2 text-xs text-neutral-600">
              <p>
                <DocLabel label={labels.storeContact} />
              </p>
              {data.store.contactEmail && <p>{data.store.contactEmail}</p>}
              {data.store.supportUrl && <p>{data.store.supportUrl}</p>}
            </div>
          )}
        </div>

        <div className="text-right">
          <h2 className="text-xl font-bold">
            <DocLabel label={labels.invoice} />
          </h2>
          <p className="mt-1 font-mono text-sm">{model.invoiceNumber}</p>
          <p className="mt-1 text-xs text-neutral-600">
            <DocLabel label={labels.date} />: {formatDate(model.order.createdAt)}
          </p>
        </div>
      </header>

      <section className="mt-5 grid gap-4 text-sm sm:grid-cols-2">
        <div>
          <h3 className="text-xs font-bold tracking-wide text-neutral-500 uppercase">
            <DocLabel label={labels.billTo} />
          </h3>
          <p className="mt-1 font-semibold">
            {model.order.customerName ?? "—"}
          </p>
          {model.order.customerPhone && (
            <p className="text-neutral-700">{model.order.customerPhone}</p>
          )}
          <p className="text-neutral-700">{model.order.customerEmail}</p>
        </div>

        <div className="sm:text-right">
          <h3 className="text-xs font-bold tracking-wide text-neutral-500 uppercase">
            <DocLabel label={labels.order} />
          </h3>
          <p className="mt-1 text-neutral-700">{model.order.status}</p>
        </div>
      </section>

      <table className="mt-5 w-full border-collapse text-sm">
        <thead>
          <tr className="border-b border-neutral-300 text-left text-xs uppercase">
            <th className="py-2 pr-2">
              <DocLabel label={labels.item} />
            </th>
            <th className="py-2 pr-2 text-right">
              <DocLabel label={labels.quantity} />
            </th>
            <th className="py-2 pr-2 text-right">
              <DocLabel label={labels.unitPrice} />
            </th>
            <th className="py-2 text-right">
              <DocLabel label={labels.lineTotal} />
            </th>
          </tr>
        </thead>
        <tbody>
          {model.items.map((item) => (
            <tr key={item.id} className="border-b border-neutral-200 align-top">
              <td className="py-2 pr-2">
                <p className="font-medium">{item.title}</p>
                {item.variantLabel && (
                  <p className="text-xs text-neutral-600">{item.variantLabel}</p>
                )}
              </td>
              <td className="py-2 pr-2 text-right">{item.quantity}</td>
              <td className="py-2 pr-2 text-right">
                {formatPrice(item.unitPriceMinor, item.currency)}
              </td>
              <td className="py-2 text-right font-medium">
                {formatPrice(item.lineTotalMinor, item.currency)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <section className="mt-4 ml-auto flex max-w-xs flex-col gap-1 text-sm">
        <div className="flex justify-between gap-4">
          <span>
            <DocLabel label={labels.subtotal} />
          </span>
          <span>
            {formatPrice(model.order.subtotalMinor, model.order.currency)}
          </span>
        </div>
        {model.order.discountMinor > 0 && (
          <div className="flex justify-between gap-4">
            <span>
              <DocLabel label={labels.discount} />
              {model.order.couponCode ? ` (${model.order.couponCode})` : ""}
            </span>
            <span>
              −{formatPrice(model.order.discountMinor, model.order.currency)}
            </span>
          </div>
        )}
        <div className="flex justify-between gap-4 border-t border-neutral-300 pt-1 text-base font-bold">
          <span>
            <DocLabel label={labels.grandTotal} />
          </span>
          <span>{formatPrice(model.totalMinor, model.order.currency)}</span>
        </div>
      </section>

      <section
        className="mt-5 rounded-lg border-2 p-4 text-center"
        style={{ borderColor: brand }}
      >
        <p className="text-xs font-bold tracking-wide uppercase">
          <DocLabel label={labels.cashOnDelivery} />
        </p>
        <p className="mt-1 text-3xl font-extrabold" style={{ color: brand }}>
          {formatPrice(model.codDueMinor, model.order.currency)}
        </p>
        <p className="mt-1 text-xs text-neutral-600">
          <DocLabel label={labels.amountToCollect} />
        </p>
      </section>

      {model.order.customerNotes && (
        <p className="mt-4 text-xs text-neutral-600">
          <strong>Notes:</strong> {model.order.customerNotes}
        </p>
      )}

      <footer className="mt-6 border-t border-neutral-200 pt-3 text-center text-xs text-neutral-500">
        <DocLabel label={labels.thankYou} />
      </footer>
    </div>
  )
}

export function PackingLabelDocument({ data }: { data: PrintOrderData }) {
  const model = buildInvoiceDocumentModel(data)
  const brand = extractBrandingColor(data.store.branding, "primaryColor", "#111827")
  const labels = INVOICE_LABELS

  return (
    <div
      className="orderops-doc mx-auto max-w-[148mm] bg-white p-4 text-black"
      style={{ fontFamily: "Arial, sans-serif" }}
    >
      <PrintStyle pageSize="A6" />
      <PrintToolbar />

      <div className="border-2 border-black p-3">
        <div className="flex items-start justify-between gap-2 border-b border-black pb-2">
          <div>
            <p className="text-lg font-extrabold" style={{ color: brand }}>
              {data.store.name}
            </p>
            <p className="text-[10px] text-neutral-600">
              <DocLabel label={labels.packingLabel} />
            </p>
          </div>
          <div className="text-right">
            <p className="font-mono text-xs font-bold">{model.invoiceNumber}</p>
            <p className="text-[10px] text-neutral-600">
              {formatDate(model.order.createdAt)}
            </p>
          </div>
        </div>

        <div className="mt-2 text-xs">
          <p className="text-[10px] font-bold tracking-wide text-neutral-500 uppercase">
            <DocLabel label={labels.deliverTo} />
          </p>
          <p className="mt-0.5 text-sm font-bold">
            {model.order.customerName ?? "—"}
          </p>
          {model.order.customerPhone && (
            <p className="font-mono text-sm">{model.order.customerPhone}</p>
          )}
          <p className="text-[10px] text-neutral-600">
            {model.order.customerEmail}
          </p>
        </div>

        <ul className="mt-2 border-t border-black pt-2 text-xs">
          {model.items.map((item) => (
            <li key={item.id} className="flex justify-between gap-2 py-0.5">
              <span>
                {item.title}
                {item.variantLabel ? ` (${item.variantLabel})` : ""}
              </span>
              <span className="shrink-0 font-bold">× {item.quantity}</span>
            </li>
          ))}
          {model.items.length === 0 && <li>—</li>}
        </ul>

        <div className="mt-2 border-t-2 border-black pt-2 text-center">
          <p className="text-[10px] font-bold tracking-wide uppercase">
            <DocLabel label={labels.codDue} />
          </p>
          <p className="text-2xl font-extrabold" style={{ color: brand }}>
            {formatPrice(model.codDueMinor, model.order.currency)}
          </p>
          <p className="text-[10px]" lang="bn" style={{ fontFamily: BANGLA_FONT_STACK }}>
            {labels.cashOnDelivery.bn} · {labels.amountToCollect.bn}
          </p>
        </div>
      </div>
    </div>
  )
}
