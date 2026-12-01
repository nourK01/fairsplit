// Organizer pages read the session cookie and live financial data on every
// request, so they render on the server at request time rather than from a
// prerendered shell — the organizer must never see stale amounts.
export const instant = false;

export default function OrganizerLayout({ children }: LayoutProps<"/o/[outingId]">) {
  return children;
}
