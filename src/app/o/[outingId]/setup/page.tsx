import { redirect } from "next/navigation";

export default async function SetupIndex({ params }: PageProps<"/o/[outingId]/setup">) {
  const { outingId } = await params;
  redirect(`/o/${outingId}/setup/details`);
}
