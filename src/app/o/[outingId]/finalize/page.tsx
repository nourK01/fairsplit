import { notFound, redirect } from "next/navigation";
import { FinalizeReview } from "@/components/dashboard/FinalizeReview";
import { loadDashboard } from "@/server/dashboard-data";
import { isUuid, requireOrganizerPage } from "@/server/session";
import { compute, loadState, toBillData } from "@/server/state";

export const metadata = { title: "Finalize · FairSplit" };

export default async function FinalizePage({ params }: PageProps<"/o/[outingId]/finalize">) {
  const { outingId } = await params;
  if (!isUuid(outingId)) notFound();
  await requireOrganizerPage(outingId);
  const state = await loadState(outingId);
  if (!state) notFound();
  if (state.status !== "open" && state.status !== "reopened") redirect(`/o/${outingId}`);

  const dashboard = await loadDashboard(state);
  const result = compute(state, "final");
  const nameOf = new Map(state.participants.map((p) => [p.id, p.display_name]));

  return (
    <FinalizeReview
      outingId={outingId}
      version={state.version}
      currency={state.currency}
      rate={state.rate?.rate ?? null}
      blocking={dashboard.issues.filter((i) => i.blocking)}
      warnings={dashboard.issues.filter((i) => !i.blocking && (i.kind === "not_joined" || i.kind === "unacknowledged"))}
      totals={{
        restaurantTotal: result.restaurantTotal.toString(),
        tipTotal: result.tipTotal.toString(),
        cakeTotal: result.cakeTotal.toString(),
        roundingSurplus: result.roundingSurplus.toString(),
        expectedTotal: result.expectedTotal.toString(),
        obligationsTotal: result.obligationsTotal.toString(),
        tipPercent: state.tip_rate_bp / 100,
      }}
      people={result.participants.map((p) => ({
        id: p.participantId,
        name: nameOf.get(p.participantId) ?? "?",
        bill: toBillData(p),
        previous: dashboard.people.find((x) => x.id === p.participantId)?.final ?? null,
        paid: dashboard.people.find((x) => x.id === p.participantId)?.paid ?? "0",
      }))}
    />
  );
}
