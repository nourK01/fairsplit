import { DetailsForm } from "@/components/setup/DetailsForm";
import { PageShell, StepTitle } from "@/components/ui";

export const metadata = { title: "New outing · FairSplit" };

export default function NewOutingPage() {
  return (
    <PageShell>
      <StepTitle eyebrow="Step 1 of 5" title="The celebration" intro="Just the basics. You can change these later." />
      <DetailsForm />
    </PageShell>
  );
}
