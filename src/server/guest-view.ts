import "server-only";
import type { Currency } from "@/lib/engine/money";
import { db } from "./db";
import type { BillData, OutingState } from "./state";

/** Everything one guest may see. Built on the server from the full state. */
export interface GuestView {
  slug: string;
  /** Confirmed "LBP per 1 USD", for showing LBP next to every dollar amount. */
  rate: string | null;
  version: number;
  outing: { title: string; placeName: string; status: OutingState["status"]; currency: Currency; tipRateBp: number };
  me: { id: string; displayName: string; isBirthday: boolean; done: boolean };
  lines: {
    id: string;
    name: string;
    category: OutingState["lines"][number]["category"];
    quantity: number;
    lineTotalMinor: string;
    /** As printed on the receipt (e.g. LBP), shown next to the dollars. */
    origCurrency: Currency;
    origLineTotalMinor: string;
    available: number;
    mySoloUnits: number;
  }[];
  /** Shared or organizer-assigned allocations that include me. */
  shares: {
    id: string;
    lineId: string;
    units: number;
    status: OutingState["allocations"][number]["status"];
    source: "guest" | "organizer";
    initiatorId: string | null;
    supersedesId: string | null;
    members: { id: string; name: string; response: string }[];
    myResponse: string;
  }[];
  /** People I can share with (attending, not me). Names only. */
  people: { id: string; name: string; isBirthday: boolean }[];
  /** Only set once the organizer has finalized: guests never see estimates. */
  bill: BillData | null;
  billIsFinal: boolean;
  /** Context for "this is an estimate" messaging. */
  openItems: { unclaimedUnits: number; pendingShares: number };
}

export async function buildGuestView(state: OutingState, participantId: string): Promise<GuestView> {
  const { data: origRows } = await db()
    .from("receipt_line")
    .select("id, orig_currency, orig_line_total_minor::text, receipt!inner(outing_id)")
    .eq("receipt.outing_id", state.id);
  const orig = new Map(
    ((origRows ?? []) as unknown as { id: string; orig_currency: Currency; orig_line_total_minor: string }[]).map((r) => [r.id, r]),
  );
  const nameOf = new Map(state.participants.map((p) => [p.id, p.display_name]));
  const me = state.participants.find((p) => p.id === participantId)!;

  const soloUnits = new Map<string, number>();
  for (const a of state.allocations) {
    if (a.kind === "solo" && a.source === "guest" && a.status === "confirmed" && a.initiator_id === participantId) {
      soloUnits.set(a.line_id, (soloUnits.get(a.line_id) ?? 0) + a.units);
    }
  }

  const shares = state.allocations
    .filter((a) => (a.kind === "shared" || a.source === "organizer") && a.members.some((m) => m.participant_id === participantId))
    .map((a) => ({
      id: a.id,
      lineId: a.line_id,
      units: a.units,
      status: a.status,
      source: a.source,
      initiatorId: a.initiator_id,
      supersedesId: a.supersedes_id,
      members: a.members.map((m) => ({ id: m.participant_id, name: nameOf.get(m.participant_id) ?? "Someone", response: m.response })),
      myResponse: a.members.find((m) => m.participant_id === participantId)!.response,
    }));

  // Final bill comes from the stored snapshot; otherwise a live estimate.
  let bill: BillData | null = null;
  let billIsFinal = false;
  if (state.status === "finalized") {
    const { data } = await db()
      .from("participant_obligation")
      .select("breakdown, calculation_snapshot!inner(outing_id, revision)")
      .eq("participant_id", participantId)
      .eq("calculation_snapshot.outing_id", state.id)
      .eq("calculation_snapshot.revision", state.current_revision)
      .maybeSingle();
    if (data) {
      bill = (data as { breakdown: BillData }).breakdown;
      billIsFinal = true;
    }
  }
  // No estimates for guests: an early total (before birthday and shared items are
  // settled) looks like a final bill. Guests only ever get the finalized one.

  return {
    slug: state.public_slug,
    rate: state.rate?.rate ?? null,
    version: state.version,
    outing: {
      title: state.title,
      placeName: state.place_name,
      status: state.status,
      currency: state.currency,
      tipRateBp: state.tip_rate_bp,
    },
    me: { id: me.id, displayName: me.display_name, isBirthday: me.is_birthday, done: me.progress === "done" },
    lines: state.lines
      .filter((l) => !l.is_cake)
      .map((l) => ({
        id: l.id,
        name: l.name,
        category: l.category,
        quantity: l.quantity,
        lineTotalMinor: l.line_total_minor,
        origCurrency: orig.get(l.id)?.orig_currency ?? state.currency,
        origLineTotalMinor: orig.get(l.id)?.orig_line_total_minor ?? l.line_total_minor,
        available: l.quantity - l.reserved_units - l.allocated_units,
        mySoloUnits: soloUnits.get(l.id) ?? 0,
      })),
    shares,
    people: state.participants
      .filter((p) => p.attended && p.id !== participantId)
      .map((p) => ({ id: p.id, name: p.display_name, isBirthday: p.is_birthday })),
    bill,
    billIsFinal,
    openItems: {
      unclaimedUnits: state.lines
        .filter((l) => !l.is_cake)
        .reduce((s, l) => s + (l.quantity - l.allocated_units), 0),
      pendingShares: state.allocations.filter((a) => a.status === "pending" || a.status === "rejected").length,
    },
  };
}

/** Names a new visitor can pick from on the join screen (no amounts). */
export function joinList(state: OutingState) {
  return state.participants
    .filter((p) => p.attended)
    .map((p) => ({ id: p.id, name: p.display_name, isBirthday: p.is_birthday, taken: p.joined }));
}
