"use client"

import { Button } from "@/components/ui/button"

export function PrintButton({ label = "Print" }: { label?: string }) {
  return (
    <Button
      type="button"
      onClick={() => window.print()}
      className="h-9 rounded-lg bg-[#FF5C00] px-4 text-sm font-semibold text-white transition-all hover:bg-[#FF6A1A] print:hidden"
    >
      {label}
    </Button>
  )
}
