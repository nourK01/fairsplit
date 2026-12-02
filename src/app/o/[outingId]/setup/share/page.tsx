import { type Readiness, ShareStep } from "@/components/setup/ShareStep";
import { PageShell, StepTitle } from "@/components/ui";
import { dualText } from "@/lib/dual";
import { formatRate, parseRate } from "@/lib/engine/currency";
import { formatMoney } from "@/lib/engine/money";
import { bpToPercent } from "@/lib/setup-schemas";
import { loadSetup } from "@/server/setup-data";

export default async function ShareStepPage({ params }: PageProps<"/o/[outingId]/setup/share">) {
  const { outingId } = await params;
  const { outing, people, receipt, rate } = await loadSetup(outingId);
  const birthday = people.filter((p) => p.isBirthday);
  const cake = BigInt(outing.cakeAmountMinor);
  const needsRate = true; // LBP is always shown next to dollars
  const parsedRate = rate ? parseRate(rate) : null;

  const summary = [
    { label: "Celebration", value: outing.title },
    { label: "Birthday", value: birthday.map((p) => `🎂 ${p.displayName}`).join(", ") || "—" },
    { label: "People added", value: `${people.length} of ~${outing.expectedAttendees}` },
    {
      label: "Receipt total",
      value: receipt.printedTotalMinor
        ? dualText(BigInt(receipt.printedTotalMinor), rate, receipt.original?.currency === "LBP" && receipt.original.printedTotal ? BigInt(receipt.original.printedTotal) : null)
        : "—",
    },
    { label: "Extra tip", value: `${bpToPercent(outing.tipRateBp)}%` },
    {
      label: "Cake",
      value:
        outing.cakeSource === "receipt_line"
          ? "On the receipt"
          : cake > 0n
            ? formatMoney(cake, outing.cakeCurrency)
            : "None",
    },
    ...(parsedRate && needsRate ? [{ label: "Rate", value: formatRate(parsedRate) }] : []),
  ];

  const readiness: Readiness[] = [
    { label: "Add a birthday guest", ok: birthday.length > 0, fix: "people" },
    { label: "Confirm the receipt", ok: receipt.status === "confirmed", fix: "receipt" },
    { label: "Confirm the dollar rate", ok: !needsRate || rate !== null, fix: "money" },
  ];

  return (
    <PageShell>
      <StepTitle title="Review & share" intro="Check the summary, then get the link for the group chat." />
      <ShareStep outingId={outingId} title={outing.title} summary={summary} readiness={readiness} />
    </PageShell>
  );
}
