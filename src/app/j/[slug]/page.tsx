import { notFound } from "next/navigation";
import { Card, PageShell, StepTitle } from "@/components/ui";
import { loadPublicOuting } from "@/server/setup-data";

export const metadata = { title: "Join · FairSplit", robots: { index: false } };

// Rendered per request: the outing's status and items must always be current.
export const instant = false;

// Placeholder guest page (M3). Joining and claiming arrive in M5.
export default async function GuestJoin({ params }: PageProps<"/j/[slug]">) {
  const { slug } = await params;
  const outing = await loadPublicOuting(slug);
  if (!outing) notFound();
  return (
    <PageShell>
      <StepTitle eyebrow="You're invited to split the bill" title={`🎂 ${outing.title}`} intro={outing.place_name || undefined} />
      <Card>
        <p className="text-gray-600">
          Picking your items opens here soon. Keep this link. You&apos;ll use it to tap your name and choose what you ordered.
        </p>
      </Card>
    </PageShell>
  );
}
