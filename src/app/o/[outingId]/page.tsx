import { notFound, redirect } from "next/navigation";
import { DashboardApp } from "@/components/dashboard/DashboardApp";
import { loadDashboard } from "@/server/dashboard-data";
import { isUuid, requireOrganizerPage, siteOrigin } from "@/server/session";
import { loadState } from "@/server/state";

export const metadata = { title: "Dashboard · FairSplit" };

export default async function DashboardPage({ params }: PageProps<"/o/[outingId]">) {
  const { outingId } = await params;
  if (!isUuid(outingId)) notFound();
  await requireOrganizerPage(outingId);
  const state = await loadState(outingId);
  if (!state) notFound();
  if (state.status === "draft") redirect(`/o/${outingId}/setup/details`);
  const data = await loadDashboard(state);
  return <DashboardApp data={data} guestLink={`${await siteOrigin()}/j/${state.public_slug}`} />;
}
