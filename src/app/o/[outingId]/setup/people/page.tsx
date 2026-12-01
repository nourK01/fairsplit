import { PeopleForm } from "@/components/setup/PeopleForm";
import { PageShell, StepTitle } from "@/components/ui";
import { toDecimalString } from "@/lib/engine/money";
import { loadSetup } from "@/server/setup-data";

export default async function PeopleStep({ params }: PageProps<"/o/[outingId]/setup/people">) {
  const { outingId } = await params;
  const { outing, people } = await loadSetup(outingId);
  const toRow = (p: (typeof people)[number]) => ({
    id: p.id,
    firstName: p.firstName,
    lastName: p.lastName,
    nickname: p.nickname,
  });
  const cake = BigInt(outing.cakeAmountMinor);
  return (
    <PageShell>
      <StepTitle title="Birthday guests & people" />
      <PeopleForm
        outingId={outingId}
        initialBirthday={people.filter((p) => p.isBirthday).map(toRow)}
        initialOthers={people.filter((p) => !p.isBirthday).map(toRow)}
        initialCake={cake > 0n ? toDecimalString(cake, outing.cakeCurrency) : ""}
        initialCakeCurrency={outing.cakeCurrency}
        cakeOnReceipt={outing.cakeSource === "receipt_line"}
      />
    </PageShell>
  );
}
