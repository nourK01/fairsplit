import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { call, failsWith, freshDb, key, seed } from "./db";

let db: PGlite;
beforeAll(async () => {
  db = await freshDb();
}, 60_000);

const exp = () => new Date(Date.now() + 86_400_000).toISOString();
let n = 0;
const tok = () => `tok-${Date.now()}-${n++}`;

async function version(outing: string) {
  const { rows } = await db.query<{ version: string }>(`select version::text from outing where id = $1`, [outing]);
  return Number(rows[0].version);
}

describe("guest joining", () => {
  it("joins by tapping a name, once", async () => {
    const f = await seed(db, { people: ["maya"], lines: { x: 1 } });
    await call(db, "guest_join_existing", f.outing, f.people.maya, tok(), exp());
    await failsWith(call(db, "guest_join_existing", f.outing, f.people.maya, tok(), exp()), "ALREADY_JOINED");
    const s = await call<{ participants: { joined: boolean; progress: string }[] }>(db, "outing_state", f.outing);
    expect(s.participants[0]).toMatchObject({ joined: true, progress: "joined" });
  });

  it("adds a new guest, refusing an exact duplicate name", async () => {
    const f = await seed(db, { people: ["maya"], lines: { x: 1 } });
    await failsWith(call(db, "guest_join_new", f.outing, "Maya", "", "", "Maya", "maya", tok(), exp()), "DUPLICATE_NAME");
    const r = await call<{ participant_id: string }>(db, "guest_join_new", f.outing, "Maya", "", "Mimi", "Maya (Mimi)", "maya", tok(), exp());
    expect(r.participant_id).toBeTruthy();
  });

  it("caps self-joins at expected attendees + 5", async () => {
    const f = await seed(db, { people: [], lines: { x: 1 } });
    await db.query(`update outing set expected_attendees = 1 where id = $1`, [f.outing]);
    for (let i = 0; i < 6; i++) await call(db, "guest_join_new", f.outing, `G${i}`, "", "", `G${i}`, `g${i}`, tok(), exp());
    await failsWith(call(db, "guest_join_new", f.outing, "Late", "", "", "Late", "late", tok(), exp()), "OUTING_FULL");
  });

  it("lets a guest back in on a new phone only after the organizer approves", async () => {
    const f = await seed(db, { people: ["omar"], lines: { x: 1 } });
    await call(db, "guest_join_existing", f.outing, f.people.omar, "old-phone", exp());
    const req = await call<{ request_id: string }>(db, "request_guest_access", f.outing, f.people.omar, "nonce-1");
    expect(await call(db, "redeem_guest_access", f.outing, "nonce-1", "new-phone", exp())).toMatchObject({ status: "pending" });
    await call(db, "resolve_access_request", f.outing, req.request_id, true);
    expect(await call(db, "redeem_guest_access", f.outing, "nonce-1", "new-phone", exp())).toMatchObject({ status: "redeemed" });
    // one-time: a second redeem gives nothing
    expect(await call(db, "redeem_guest_access", f.outing, "nonce-1", "third", exp())).toMatchObject({ status: "expired" });
    const { rows } = await db.query<{ token_hash: string }>(
      `select token_hash from participant_session where participant_id = $1 and revoked_at is null`, [f.people.omar]);
    expect(rows.map((r) => r.token_hash)).toEqual(["new-phone"]); // old phone signed out
  });
});

describe("organizer flags", () => {
  it("can't mark someone absent while they have items", async () => {
    const f = await seed(db, { people: ["a", "b"], lines: { x: 1 } });
    await call(db, "claim_units", f.outing, f.people.a, f.lines.x, 1, key());
    await failsWith(call(db, "set_participant_flags", f.outing, f.people.a, false, false, true), "HAS_ITEMS");
    await call(db, "set_participant_flags", f.outing, f.people.b, false, false, true);
    await call(db, "set_participant_flags", f.outing, f.people.a, true, true, true);
    const { rows } = await db.query<{ is_contributor: boolean }>(`select is_contributor from participant where id = $1`, [f.people.a]);
    expect(rows[0].is_contributor).toBe(false); // birthday guests never contribute
  });
});

describe("finalization", () => {
  async function ready() {
    const f = await seed(db, { people: ["ali", "maya"], lines: { x: 2 } });
    await db.query(`update participant set is_birthday = true, is_contributor = false where id = $1`, [f.people.ali]);
    await call(db, "claim_units", f.outing, f.people.ali, f.lines.x, 1, key());
    return f;
  }
  const obligations = (f: Awaited<ReturnType<typeof ready>>) =>
    JSON.stringify([
      { participant_id: f.people.ali, amount_minor: 0, breakdown: {} },
      { participant_id: f.people.maya, amount_minor: 2200, breakdown: {} },
    ]);

  it("refuses while items are unclaimed, shares are open, or the state changed", async () => {
    const f = await ready();
    await failsWith(call(db, "finalize_outing", f.outing, await version(f.outing), "1", "h", 2200, "{}", obligations(f), null), "UNCLAIMED");
    await call(db, "create_share", f.outing, f.people.maya, f.lines.x, 1, [f.people.maya, f.people.ali], key());
    await failsWith(call(db, "finalize_outing", f.outing, await version(f.outing), "1", "h", 2200, "{}", obligations(f), null), "OPEN_SHARES");
    await failsWith(call(db, "finalize_outing", f.outing, 1, "1", "h", 2200, "{}", obligations(f), null), "STALE");
  });

  it("locks claims, stores the snapshot, and reopens keeping history", async () => {
    const f = await ready();
    await call(db, "claim_units", f.outing, f.people.maya, f.lines.x, 1, key());
    await failsWith(call(db, "finalize_outing", f.outing, await version(f.outing), "1", "h", 9999, "{}", obligations(f), null), "NOT_RECONCILED");
    const r = await call<{ revision: number }>(db, "finalize_outing", f.outing, await version(f.outing), "1", "h", 2200, "{}", obligations(f), null);
    expect(r.revision).toBe(1);
    await failsWith(call(db, "claim_units", f.outing, f.people.maya, f.lines.x, -1, key()), "OUTING_NOT_OPEN");

    await call(db, "record_payment", f.outing, f.people.maya, 1000, "USD", 1000, null, "cash", "");
    await failsWith(call(db, "reopen_outing", f.outing, ""), "REASON_REQUIRED");
    await call(db, "reopen_outing", f.outing, "Maya had a second drink");
    await call(db, "claim_units", f.outing, f.people.maya, f.lines.x, -1, key()); // editable again
    await call(db, "claim_units", f.outing, f.people.maya, f.lines.x, 1, key());
    const r2 = await call<{ revision: number }>(db, "finalize_outing", f.outing, await version(f.outing), "1", "h", 2200, "{}", obligations(f), null);
    expect(r2.revision).toBe(2);
    const { rows } = await db.query<{ revision: number; status: string }>(
      `select revision, status from finalization_revision where outing_id = $1 order by revision`, [f.outing]);
    expect(rows).toEqual([{ revision: 1, status: "superseded" }, { revision: 2, status: "active" }]);
    const { rows: pays } = await db.query(`select 1 from payment where outing_id = $1 and voided_at is null`, [f.outing]);
    expect(pays).toHaveLength(1); // payments survive reopening
  });
});

describe("payments", () => {
  it("only after finalizing; voids need a reason and keep the record", async () => {
    const f = await seed(db, { people: ["a"], lines: { x: 1 } });
    await failsWith(call(db, "record_payment", f.outing, f.people.a, 100, "USD", 100, null, "cash", ""), "WRONG_STATUS");
    await db.query(`update outing set status = 'finalized' where id = $1`, [f.outing]);
    await failsWith(call(db, "record_payment", f.outing, f.people.a, 0, "USD", 0, null, "cash", ""), "INVALID_AMOUNT");
    const p = await call<{ payment_id: string }>(db, "record_payment", f.outing, f.people.a, 500, "USD", 500, null, "cash", "");
    await failsWith(call(db, "void_payment", f.outing, p.payment_id, ""), "REASON_REQUIRED");
    await call(db, "void_payment", f.outing, p.payment_id, "Entered twice");
    await failsWith(call(db, "void_payment", f.outing, p.payment_id, "again"), "ALREADY_CLOSED");
    const { rows } = await db.query<{ void_reason: string }>(`select void_reason from payment where id = $1`, [p.payment_id]);
    expect(rows[0].void_reason).toBe("Entered twice");
  });
});
