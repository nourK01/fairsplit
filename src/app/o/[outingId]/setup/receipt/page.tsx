import { ReceiptEditor } from "@/components/setup/ReceiptEditor";
import { PageShell, StepTitle } from "@/components/ui";
import { loadSetup } from "@/server/setup-data";

export default async function ReceiptStep({ params }: PageProps<"/o/[outingId]/setup/receipt">) {
  const { outingId } = await params;
  const data = await loadSetup(outingId);
  return (
    <PageShell>
      <StepTitle title="The restaurant receipt" intro="Enter each line as printed. We check it adds up before anyone sees it." />
      {/* key: remount with fresh state after the receipt is locked/unlocked */}
      <ReceiptEditor key={data.receipt.status} data={data} />
    </PageShell>
  );
}
