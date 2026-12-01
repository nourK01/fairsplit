import Link from "next/link";
import { MoneyForm } from "@/components/setup/MoneyForm";
import { stepHref } from "@/components/setup/steps";
import { Notice, PageShell, StepTitle } from "@/components/ui";
import { loadSetup } from "@/server/setup-data";

export default async function MoneyStep({ params }: PageProps<"/o/[outingId]/setup/money">) {
  const { outingId } = await params;
  const data = await loadSetup(outingId);
  return (
    <PageShell>
      <StepTitle title="Money settings" intro="Sensible defaults are already set. Change only what you need." />
      {data.receipt.status !== "confirmed" && (
        <div className="mb-5">
          <Notice tone="warning">
            The receipt isn&apos;t confirmed yet. <Link className="underline" href={stepHref(outingId, "receipt")}>Finish it first</Link> so these numbers are right.
          </Notice>
        </div>
      )}
      <MoneyForm data={data} />
    </PageShell>
  );
}
