import { redirect } from "next/navigation";
import { CopyButton } from "@/components/CopyButton";
import { Card, Notice, PageShell, StepTitle } from "@/components/ui";
import { formatMoney } from "@/lib/engine/money";
import { requireOrganizerPage, siteOrigin } from "@/server/session";
import { loadSetup } from "@/server/setup-data";

export const metadata = { title: "Dashboard · FairSplit" };

// Placeholder dashboard (M3). Live progress, issues and finalization arrive in M6.
export default async function Dashboard({ params }: PageProps<"/o/[outingId]">) {
  const { outingId } = await params;
  await requireOrganizerPage(outingId);
  const { outing, people, receipt } = await loadSetup(outingId);
  if (outing.status === "draft") redirect(`/o/${outingId}/setup/details`);
  const guestLink = `${await siteOrigin()}/j/${outing.publicSlug}`;
  const birthday = people.filter((p) => p.isBirthday);

  return (
    <PageShell>
      <StepTitle eyebrow="Organizer dashboard" title={outing.title} intro={outing.placeName || undefined} />
      <div className="space-y-4">
        <Card className="space-y-3">
          <h2 className="font-semibold">Guest link</h2>
          <p className="break-all rounded-[10px] bg-gray-50 px-3 py-2 text-sm">{guestLink}</p>
          <CopyButton text={guestLink} label="Copy link" />
        </Card>
        <Card className="divide-y divide-gray-200 p-0">
          <Row label="Birthday" value={birthday.map((p) => `🎂 ${p.displayName}`).join(", ")} />
          <Row label="People added" value={`${people.length}`} />
          <Row label="Receipt items" value={`${receipt.lines.length}`} />
          <Row
            label="Receipt total"
            value={receipt.printedTotalMinor ? formatMoney(BigInt(receipt.printedTotalMinor), outing.accountingCurrency) : "—"}
          />
        </Card>
        <Notice>
          Guests will be able to join and pick their items from this link in the next update. Live progress, fixing problems,
          finalizing and payments will appear here too.
        </Notice>
      </div>
    </PageShell>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-4 px-4 py-3">
      <span className="text-gray-600">{label}</span>
      <span className="money text-right font-medium" dir="auto">{value}</span>
    </div>
  );
}
