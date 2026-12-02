import { ReceiptEditor } from "@/components/setup/ReceiptEditor";
import { PageShell, StepTitle } from "@/components/ui";
import { loadSetup } from "@/server/setup-data";

export default async function ReceiptStep({ params }: PageProps<"/o/[outingId]/setup/receipt">) {
  const { outingId } = await params;
  const data = await loadSetup(outingId);
  return (
    <PageShell>
      <StepTitle title="The restaurant receipt" intro="Snap it and we'll read it. Nobody sees it until you confirm it adds up." />
      {/* key: remount with fresh state after the receipt is locked/unlocked */}
      <ReceiptEditor key={data.receipt.status} data={data} />
    </PageShell>
  );
}
