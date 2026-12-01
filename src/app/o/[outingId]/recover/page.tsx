import { RecoverForm } from "@/components/auth/OrganizerAccess";
import { PageShell, StepTitle } from "@/components/ui";

export const metadata = { title: "Reset PIN · FairSplit" };

export default async function RecoverPage({ params }: PageProps<"/o/[outingId]/recover">) {
  const { outingId } = await params;
  return (
    <PageShell>
      <StepTitle eyebrow="Organizer" title="Set a new PIN" intro="Use the recovery code you saved when you shared the outing." />
      <RecoverForm outingId={outingId} />
    </PageShell>
  );
}
