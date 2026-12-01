import { redirect } from "next/navigation";
import { StepNav } from "@/components/setup/StepNav";
import { requireOrganizerPage } from "@/server/session";
import { loadSetup } from "@/server/setup-data";

export default async function SetupLayout({ children, params }: LayoutProps<"/o/[outingId]/setup">) {
  const { outingId } = await params;
  await requireOrganizerPage(outingId);
  const data = await loadSetup(outingId);
  // After sharing, changes go through the dashboard (with guest-safe rules).
  if (data.outing.status !== "draft") redirect(`/o/${outingId}`);
  return (
    <>
      <StepNav outingId={outingId} title={data.outing.title} />
      {children}
    </>
  );
}
