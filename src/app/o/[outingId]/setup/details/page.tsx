import { DetailsForm } from "@/components/setup/DetailsForm";
import { PageShell, StepTitle } from "@/components/ui";
import { loadSetup } from "@/server/setup-data";

export default async function DetailsStep({ params }: PageProps<"/o/[outingId]/setup/details">) {
  const { outingId } = await params;
  const { outing } = await loadSetup(outingId);
  return (
    <PageShell>
      <StepTitle title="The celebration" />
      <DetailsForm
        outingId={outingId}
        initial={{
          title: outing.title,
          celebrationDate: outing.celebrationDate,
          placeName: outing.placeName,
          expectedAttendees: outing.expectedAttendees,
        }}
      />
    </PageShell>
  );
}
