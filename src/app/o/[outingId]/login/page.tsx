import { LoginForm } from "@/components/auth/OrganizerAccess";
import { PageShell, StepTitle } from "@/components/ui";

export const metadata = { title: "Unlock outing · FairSplit" };

export default async function LoginPage({ params }: PageProps<"/o/[outingId]/login">) {
  const { outingId } = await params;
  return (
    <PageShell>
      <StepTitle eyebrow="Organizer" title="Unlock this outing" intro="Enter the PIN you chose when you shared it." />
      <LoginForm outingId={outingId} />
    </PageShell>
  );
}
