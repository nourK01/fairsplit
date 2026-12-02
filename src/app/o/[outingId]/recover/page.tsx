import { redirect } from "next/navigation";

// PINs were removed: the organizer link alone opens the outing.
export default async function RecoverPage({ params }: PageProps<"/o/[outingId]/recover">) {
  const { outingId } = await params;
  redirect(`/o/${outingId}/login`);
}
