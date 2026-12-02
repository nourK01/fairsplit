import { LoginForm } from "@/components/auth/OrganizerAccess";
import { PageShell, StepTitle } from "@/components/ui";

export const metadata = { title: "Organizer · FairSplit" };

export default async function LoginPage({ params }: PageProps<"/o/[outingId]/login">) {
  const { outingId } = await params;
  return (
    <PageShell>
      <StepTitle eyebrow="Organizer" title="Opening your outing" />
      <LoginForm outingId={outingId} />
    </PageShell>
  );
}
