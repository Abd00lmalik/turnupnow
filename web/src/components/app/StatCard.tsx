import { cn } from "@/lib/cn";
import { formatAmount } from "@/lib/format";
import type { AssetCode } from "@/lib/stellar/constants";

export interface StatCardProps {
  label: string;
  /** Integer smallest units of `asset` (money variant). */
  valueStroops?: number;
  /** Deposit asset for the money variant (default XLM). */
  asset?: AssetCode;
  /** Plain display value (count variant) - takes precedence. */
  valueText?: string;
  tone?: "default" | "accent" | "success" | "warning" | "error";
  sub?: string;
  className?: string;
}

const toneClasses = {
  default: "text-ink",
  accent: "text-accent-deep",
  success: "text-success-strong",
  warning: "text-warning-strong",
  error: "text-error-strong",
} as const;

/** Stat tile with tabular numerals - money or count. */
export function StatCard({
  label,
  valueStroops,
  asset = "XLM",
  valueText,
  tone = "default",
  sub,
  className,
}: StatCardProps) {
  const value =
    valueText !== undefined
      ? valueText
      : valueStroops !== undefined
        ? formatAmount(valueStroops, asset)
        : "N/A";
  const unit =
    valueText === undefined && valueStroops !== undefined ? (
      <span className="ml-1 text-[12px] font-bold text-ink-muted">{asset}</span>
    ) : null;
  return (
    <div
      className={cn(
        "rounded-xl border border-border bg-surface p-4 shadow-card",
        className,
      )}
    >
      <p className="text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
        {label}
      </p>
      <p className={cn("num mt-1 font-display text-xl font-extrabold", toneClasses[tone])}>
        {value}
        {unit}
      </p>
      {sub && <p className="mt-1 text-[12px] text-ink-muted">{sub}</p>}
    </div>
  );
}
