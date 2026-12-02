import { lbpFor } from "@/lib/dual";
import { formatMoney } from "@/lib/engine/money";
import { cx } from "./ui";

/**
 * Dollars with Lebanese pounds right next to them:
 *   $10.06 ≈ 900,000 LBP
 * Pass `lbp` when the exact original LBP amount is known (no ≈ then).
 */
export function Dual({
  usd,
  rate,
  lbp,
  className,
  stacked,
}: {
  usd: bigint | string;
  rate: string | null;
  lbp?: bigint | string | null;
  className?: string;
  stacked?: boolean;
}) {
  const u = typeof usd === "string" ? BigInt(usd) : usd;
  const exact = lbp === undefined || lbp === null ? null : typeof lbp === "string" ? BigInt(lbp) : lbp;
  const l = u === 0n ? null : (exact ?? lbpFor(u, rate)); // "$0.00" needs no LBP twin
  return (
    <span className={cx("money", stacked ? "inline-flex flex-col items-end leading-tight" : "whitespace-nowrap", className)}>
      <span>{formatMoney(u, "USD")}</span>
      {l !== null && (
        <span className={cx("text-xs font-normal text-gray-600", !stacked && "ml-1.5")}>
          {exact === null ? "≈ " : ""}
          {formatMoney(l, "LBP")}
        </span>
      )}
    </span>
  );
}
