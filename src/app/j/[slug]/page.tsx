import { notFound } from "next/navigation";
import { GuestApp } from "@/components/guest/GuestApp";
import { JoinScreen } from "@/components/guest/JoinScreen";
import { FsError } from "@/server/errors";
import { currentGuest, getRequestNonce, outingIdForSlug } from "@/server/guest-session";
import { buildGuestView, joinList } from "@/server/guest-view";
import { loadState } from "@/server/state";

export const metadata = { title: "FairSplit", robots: { index: false } };

// Rendered per request: items, availability and bills must always be current.
export const instant = false;

export default async function GuestPage({ params }: PageProps<"/j/[slug]">) {
  const { slug } = await params;
  let outingId: string;
  try {
    outingId = await outingIdForSlug(slug);
  } catch (e) {
    if (e instanceof FsError) notFound();
    throw e;
  }
  const [state, participantId] = await Promise.all([loadState(outingId), currentGuest(outingId)]);
  if (!state) notFound();

  if (!participantId) {
    return (
      <JoinScreen
        slug={slug}
        title={state.title}
        place={state.place_name}
        people={joinList(state)}
        waitingForApproval={(await getRequestNonce(outingId)) !== null}
      />
    );
  }
  return <GuestApp view={await buildGuestView(state, participantId)} />;
}
