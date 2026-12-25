import { Badge } from "@/components/ui/badge"
import {
  RISK_DISCLAIMER,
  RISK_LEVEL_LABELS,
  RISK_SCOPE_LABEL,
  type RiskAssessment,
  type RiskLevel,
} from "@/lib/orderops/risk"
import { cn } from "@/lib/utils"

const LEVEL_STYLES: Record<RiskLevel, string> = {
  LOW: "border-emerald-500/40 text-emerald-300",
  MEDIUM: "border-amber-500/40 text-amber-300",
  HIGH: "border-red-500/40 text-red-300",
}

export function RiskBadge({
  assessment,
  compact = false,
}: {
  assessment: RiskAssessment
  compact?: boolean
}) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Badge
          variant="outline"
          className={cn("border", LEVEL_STYLES[assessment.level])}
        >
          {RISK_LEVEL_LABELS[assessment.level]} · {assessment.score}/100
        </Badge>
        <span className="text-[11px] tracking-wide text-white/40 uppercase">
          {RISK_SCOPE_LABEL}
        </span>
      </div>

      {!compact && (
        <>
          <ul className="flex flex-col gap-1.5 text-xs text-white/55">
            {assessment.factors.map((factor) => (
              <li key={factor.key} className="flex items-center justify-between gap-3">
                <span>
                  {factor.label}
                  {factor.key === "return_rate"
                    ? ` (${Math.round(factor.value * 100)}%)`
                    : ` × ${factor.value}`}
                </span>
                <span className="font-mono text-white/45">
                  +{factor.points} pts
                </span>
              </li>
            ))}
          </ul>
          <p className="text-[11px] leading-relaxed text-white/35">
            {RISK_DISCLAIMER}
          </p>
        </>
      )}
    </div>
  )
}
