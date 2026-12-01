/**
 * Live checks against the hosted Supabase project (run: npm run test:live).
 * Needs .env.local. Creates a throwaway outing and deletes it afterwards.
 * Not run in CI (no secrets there).
 */
import { randomBytes, randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

try {
  process.loadEnvFile(".env.local");
} catch {
  /* fall through to the checks below */
}
const URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SECRET = process.env.SUPABASE_SECRET_KEY;
const PUBLISHABLE = process.env.SUPABASE_PUBLISHABLE_KEY;
if (!URL || !SECRET || !PUBLISHABLE) {
  throw new Error("Live tests need NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SECRET_KEY and SUPABASE_PUBLISHABLE_KEY in .env.local");
}

const opts = { auth: { persistSession: false, autoRefreshToken: false } };
const admin: SupabaseClient = createClient(URL, SECRET, opts);
const publicClient: SupabaseClient = createClient(URL, PUBLISHABLE, opts);
/** A separate client (own HTTP connections) per simulated phone. */
const phone = () => createClient(URL, SECRET, opts);

let outingId = "";
let receiptId = "";
const people: string[] = [];

async function must<T>(p: PromiseLike<{ data: T; error: unknown }>): Promise<T> {
  const { data, error } = await p;
  if (error) throw new Error(JSON.stringify(error));
  return data;
}

async function addLine(name: string, quantity: number): Promise<string> {
  const row = await must(
    admin
      .from("receipt_line")
      .insert({
        receipt_id: receiptId,
        position: 0,
        name,
        quantity,
        orig_currency: "USD",
        orig_line_total_minor: 500 * quantity,
        line_total_minor: 500 * quantity,
      })
      .select("id")
      .single(),
  );
  return (row as { id: string }).id;
}

async function lineState(id: string) {
  return (await must(
    admin.from("receipt_line").select("quantity, reserved_units, allocated_units").eq("id", id).single(),
  )) as { quantity: number; reserved_units: number; allocated_units: number };
}

beforeAll(async () => {
  const outing = (await must(
    admin
      .from("outing")
      .insert({
        public_slug: `live-test-${randomBytes(12).toString("hex")}`,
        admin_key_hash: "live-test",
        title: "LIVE TEST — safe to delete",
        celebration_date: new Date().toISOString().slice(0, 10),
        expected_attendees: 20,
        status: "open",
      })
      .select("id")
      .single(),
  )) as { id: string };
  outingId = outing.id;
  const receipt = (await must(
    admin.from("receipt").insert({ outing_id: outingId, status: "confirmed" }).select("id").single(),
  )) as { id: string };
  receiptId = receipt.id;
  const rows = (await must(
    admin
      .from("participant")
      .insert(
        Array.from({ length: 12 }, (_, i) => ({
          outing_id: outingId,
          first_name: `Guest${i}`,
          display_name: `Guest ${i}`,
          name_key: `guest${i}`,
          source: "prefilled",
        })),
      )
      .select("id"),
  )) as { id: string }[];
  people.push(...rows.map((r) => r.id));
}, 30_000);

afterAll(async () => {
  if (outingId) {
    // Cascades to everything, including the audit rows of this test outing.
    await admin.from("outing").delete().eq("id", outingId);
    const { count } = await admin
      .from("audit_event")
      .select("id", { count: "exact", head: true })
      .eq("outing_id", outingId);
    expect(count).toBe(0);
  }
}, 30_000);

describe("live: simultaneous taps from separate phones", () => {
  it("12 people tap the last lemonade at once → exactly one gets it", async () => {
    const line = await addLine("Lemonade (race)", 1);
    const results = await Promise.all(
      people.map((p) =>
        phone().rpc("claim_units", {
          p_outing: outingId, p_participant: p, p_line: line, p_delta: 1, p_idem: randomUUID(),
        }),
      ),
    );
    const ok = results.filter((r) => !r.error);
    const soldOut = results.filter((r) => r.error?.message === "FS_SOLD_OUT");
    expect(ok).toHaveLength(1);
    expect(soldOut).toHaveLength(11);
    expect(await lineState(line)).toMatchObject({ allocated_units: 1, reserved_units: 0 });
  }, 60_000);

  it("12 people race for 5 platters (some claiming, some sharing) → never more than 5 handed out", async () => {
    const line = await addLine("Platter (race)", 5);
    const results = await Promise.all(
      people.map((p, i) =>
        i % 2 === 0
          ? phone().rpc("claim_units", {
              p_outing: outingId, p_participant: p, p_line: line, p_delta: 1, p_idem: randomUUID(),
            })
          : phone().rpc("create_share", {
              p_outing: outingId, p_initiator: p, p_line: line, p_units: 1,
              p_members: [p, people[(i + 1) % people.length]], p_idem: randomUUID(),
            }),
      ),
    );
    const ok = results.filter((r) => !r.error).length;
    const unexpected = results.filter((r) => r.error && r.error.message !== "FS_SOLD_OUT");
    expect(unexpected).toEqual([]);
    expect(ok).toBe(5);
    const s = await lineState(line);
    expect(s.allocated_units + s.reserved_units).toBe(5);
  }, 60_000);

  it("the same request retried 6 times at once counts once", async () => {
    const line = await addLine("Fries (retry)", 3);
    const key = randomUUID();
    const results = await Promise.all(
      Array.from({ length: 6 }, () =>
        phone().rpc("claim_units", {
          p_outing: outingId, p_participant: people[0], p_line: line, p_delta: 1, p_idem: key,
        }),
      ),
    );
    // Each attempt either returns the stored answer or hits the duplicate-key
    // guard (which the app retries); none may add a second unit.
    for (const r of results) {
      if (r.error) expect(r.error.code).toBe("23505");
    }
    expect(results.some((r) => !r.error)).toBe(true);
    expect(await lineState(line)).toMatchObject({ allocated_units: 1 });
  }, 60_000);

  it("counters still match the allocations after all that", async () => {
    const rows = await must(admin.rpc("line_invariant_violations", { p_outing: outingId }));
    expect(rows).toEqual([]);
  });
});

describe("live: the public (publishable) key is locked out", () => {
  it("cannot read any table", async () => {
    for (const table of ["outing", "participant", "receipt_line", "allocation", "payment", "audit_event"]) {
      const { data, error } = await publicClient.from(table).select("*").limit(1);
      // Either an explicit permission error or no rows at all.
      expect(error !== null || (data ?? []).length === 0, table).toBe(true);
    }
    const { data } = await publicClient.from("outing").select("id").eq("id", outingId);
    expect(data ?? []).toEqual([]);
  });

  it("cannot write", async () => {
    // The request may return an error or silently match zero rows; either way nothing changes.
    await publicClient.from("outing").update({ title: "hacked" }).eq("id", outingId);
    await publicClient.from("participant").delete().eq("outing_id", outingId);
    const row = (await must(admin.from("outing").select("title").eq("id", outingId).single())) as {
      title: string;
    };
    expect(row.title).toBe("LIVE TEST — safe to delete");
    const { count } = await admin
      .from("participant")
      .select("id", { count: "exact", head: true })
      .eq("outing_id", outingId);
    expect(count).toBe(12);
  });

  it("cannot call the claim functions", async () => {
    const line = await addLine("Cake slice (anon)", 1);
    const { error } = await publicClient.rpc("claim_units", {
      p_outing: outingId, p_participant: people[0], p_line: line, p_delta: 1, p_idem: randomUUID(),
    });
    expect(error).not.toBeNull();
    expect(error!.message).not.toMatch(/^FS_/); // refused before any business logic ran
    expect(await lineState(line)).toMatchObject({ allocated_units: 0 });
  });
});
