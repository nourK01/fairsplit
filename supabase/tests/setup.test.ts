import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { call, failsWith, freshDb } from "./db";

let db: PGlite;
beforeAll(async () => {
  db = await freshDb();
}, 60_000);

let n = 0;
async function draft() {
  const r = await call<{ outing_id: string }>(
    db, "create_outing_draft",
    `slug-${Date.now()}-${n++}-padpadpadpad`, "adminhash", "Ali's 30th", "2026-12-12", "Em Sherif", 8,
    `session-${Date.now()}-${n++}`, new Date(Date.now() + 86_400_000).toISOString(),
  );
  return r.outing_id;
}

const person = (first: string, birthday = false, extra: Record<string, unknown> = {}) => ({
  first_name: first, last_name: "", nickname: "", display_name: first,
  name_key: first.toLowerCase(), is_birthday: birthday, ...extra,
});

const line = (name: string, qty: number, total: number, extra: Record<string, unknown> = {}) => ({
  name, category: "food", quantity: qty, orig_currency: "USD", orig_unit_minor: null,
  orig_line_total_minor: total, line_total_minor: total, conversion_residue: null, is_cake: false, ...extra,
});

async function status(outing: string) {
  const { rows } = await db.query<{ status: string }>(`select status from outing where id = $1`, [outing]);
  return rows[0].status;
}

describe("create_outing_draft", () => {
  it("creates outing, empty credential, draft receipt and a session in one go", async () => {
    const id = await draft();
    const { rows } = await db.query<Record<string, unknown>>(
      `select o.status, c.pin_hash, r.status as receipt_status,
              (select count(*) from organizer_session s where s.outing_id = o.id)::int as sessions
         from outing o join organizer_credential c on c.outing_id = o.id join receipt r on r.outing_id = o.id
        where o.id = $1`,
      [id],
    );
    expect(rows[0]).toEqual({ status: "draft", pin_hash: null, receipt_status: "draft", sessions: 1 });
  });
});

describe("save_setup_people", () => {
  it("requires a birthday guest and replaces the list on re-save", async () => {
    const id = await draft();
    await failsWith(call(db, "save_setup_people", id, JSON.stringify([person("Maya")]), 0, "USD"), "NO_BIRTHDAY_GUEST");
    await call(db, "save_setup_people", id, JSON.stringify([person("Ali", true), person("Maya"), person("Omar")]), 3000, "USD");
    const { rows } = await db.query<{ id: string; first_name: string; is_contributor: boolean }>(
      `select id, first_name, is_contributor from participant where outing_id = $1 order by first_name`, [id],
    );
    expect(rows.map((r) => [r.first_name, r.is_contributor])).toEqual([["Ali", false], ["Maya", true], ["Omar", true]]);

    // Keep Ali (by id), rename Maya → Lina (by id), drop Omar.
    const ali = rows.find((r) => r.first_name === "Ali")!.id;
    const maya = rows.find((r) => r.first_name === "Maya")!.id;
    await call(db, "save_setup_people", id,
      JSON.stringify([person("Ali", true, { id: ali }), person("Lina", false, { id: maya })]), 3000, "USD");
    const { rows: after } = await db.query<{ id: string; first_name: string }>(
      `select id, first_name from participant where outing_id = $1 order by first_name`, [id]);
    expect(after).toEqual([{ id: ali, first_name: "Ali" }, { id: maya, first_name: "Lina" }]);
  });

  it("refuses two identical names without a nickname, and allows them with one", async () => {
    const id = await draft();
    await failsWith(
      call(db, "save_setup_people", id, JSON.stringify([person("Ali", true), person("Maya"), person("Maya")]), 0, "USD"),
      "DUPLICATE_NAME",
    );
    await call(db, "save_setup_people", id,
      JSON.stringify([person("Ali", true), person("Maya"), person("Maya", false, { nickname: "Mimi" })]), 0, "USD");
  });

  it("swapping two people's names doesn't trip the uniqueness check", async () => {
    const id = await draft();
    await call(db, "save_setup_people", id, JSON.stringify([person("Ali", true), person("Maya"), person("Omar")]), 0, "USD");
    const { rows } = await db.query<{ id: string; first_name: string }>(
      `select id, first_name from participant where outing_id = $1`, [id]);
    const byName = Object.fromEntries(rows.map((r) => [r.first_name, r.id]));
    await call(db, "save_setup_people", id, JSON.stringify([
      person("Ali", true, { id: byName.Ali }), person("Omar", false, { id: byName.Maya }), person("Maya", false, { id: byName.Omar }),
    ]), 0, "USD");
  });
});

describe("receipt: save, reconcile, confirm", () => {
  it("only confirms when items + charges equal the printed total exactly", async () => {
    const id = await draft();
    const lines = JSON.stringify([line("Chicken", 2, 3600), line("Lemonade", 3, 1500)]);
    const adj = JSON.stringify([{ kind: "service_charge", label: "Service", amount_minor: 510, treatment: "additive" }]);
    await call(db, "save_receipt_draft", id, "USD", 5611, lines, adj);
    await failsWith(call(db, "confirm_receipt", id), "RECEIPT_MISMATCH");
    await call(db, "save_receipt_draft", id, "USD", 5610, lines, adj);
    expect(await call(db, "confirm_receipt", id)).toMatchObject({ status: "confirmed" });
    // locked until explicitly reopened
    await failsWith(call(db, "save_receipt_draft", id, "USD", 5610, lines, adj), "RECEIPT_CONFIRMED");
    await call(db, "reopen_receipt_draft", id);
    await call(db, "save_receipt_draft", id, "USD", 5610, lines, adj);
  });

  it("ignores charges already included in prices and subtracts discounts", async () => {
    const id = await draft();
    await call(db, "save_receipt_draft", id, "USD", 4500,
      JSON.stringify([line("Platter", 1, 5000)]),
      JSON.stringify([
        { kind: "tax", label: "VAT incl.", amount_minor: 495, treatment: "included_in_prices" },
        { kind: "discount", label: "Promo", amount_minor: -500, treatment: "additive" },
      ]));
    expect(await call(db, "confirm_receipt", id)).toMatchObject({ status: "confirmed" });
  });

  it("needs a confirmed rate for mixed-currency lines", async () => {
    const id = await draft();
    const mixed = JSON.stringify([line("Arguileh", 1, 1517, { orig_currency: "LBP", orig_line_total_minor: 1350000 })]);
    await failsWith(call(db, "save_receipt_draft", id, "USD", 1517, mixed, "[]"), "RATE_REQUIRED");
    await call(db, "set_exchange_rate", id, "89000");
    await call(db, "save_receipt_draft", id, "USD", 1517, mixed, "[]");
  });

  it("a cake on the receipt replaces the separate cake price", async () => {
    const id = await draft();
    await call(db, "save_setup_people", id, JSON.stringify([person("Ali", true)]), 3000, "USD");
    await call(db, "save_receipt_draft", id, "USD", 3000, JSON.stringify([line("Cake", 1, 3000, { is_cake: true })]), "[]");
    const { rows } = await db.query<{ cake_source: string; cake_amount_minor: string }>(
      `select cake_source, cake_amount_minor::text from outing where id = $1`, [id]);
    expect(rows[0]).toEqual({ cake_source: "receipt_line", cake_amount_minor: "0" });
  });
});

describe("exchange rate", () => {
  it("supersedes the old rate and keeps exactly one active", async () => {
    const id = await draft();
    await call(db, "set_exchange_rate", id, "89000");
    await call(db, "set_exchange_rate", id, "89000"); // no-op
    await call(db, "set_exchange_rate", id, "89500.5");
    const { rows } = await db.query<{ rate: string; active: boolean }>(
      `select rate::text, superseded_at is null as active from exchange_rate where outing_id = $1 order by confirmed_at`, [id]);
    expect(rows).toEqual([{ rate: "89000.000000", active: false }, { rate: "89500.500000", active: true }]);
    await failsWith(call(db, "set_exchange_rate", id, "0"), "INVALID_RATE");
  });
});

describe("publish_outing", () => {
  const H = "x".repeat(40);

  it("checks every precondition, then opens the outing", async () => {
    const id = await draft();
    await failsWith(call(db, "publish_outing", id, H, H, H), "RECEIPT_NOT_CONFIRMED");
    await call(db, "save_receipt_draft", id, "USD", 1000, JSON.stringify([line("Tea", 1, 1000)]), "[]");
    await call(db, "confirm_receipt", id);
    await failsWith(call(db, "publish_outing", id, H, H, H), "NO_BIRTHDAY_GUEST");
    await call(db, "save_setup_people", id, JSON.stringify([person("Ali", true)]), 0, "USD");
    await failsWith(call(db, "publish_outing", id, "short", H, H), "INVALID_CREDENTIALS");
    expect(await call(db, "publish_outing", id, H, H, H)).toMatchObject({ status: "open" });
    expect(await status(id)).toBe("open");
    // setup steps are closed afterwards
    await failsWith(call(db, "save_setup_people", id, JSON.stringify([person("Ali", true)]), 0, "USD"), "WRONG_STATUS");
    await failsWith(call(db, "publish_outing", id, H, H, H), "WRONG_STATUS");
  });

  it("requires a rate when the cake is in the other currency", async () => {
    const id = await draft();
    await call(db, "save_setup_people", id, JSON.stringify([person("Ali", true)]), 2000000, "LBP");
    await call(db, "save_receipt_draft", id, "USD", 1000, JSON.stringify([line("Tea", 1, 1000)]), "[]");
    await call(db, "confirm_receipt", id);
    await failsWith(call(db, "publish_outing", id, H, H, H), "RATE_REQUIRED");
    await call(db, "set_exchange_rate", id, "89000");
    await call(db, "publish_outing", id, H, H, H);
  });
});

describe("PIN attempts", () => {
  it("locks after 5 failures for 15 minutes, then doubles", async () => {
    const id = await draft();
    for (let i = 1; i <= 4; i++) {
      const r = await call<{ locked_until: string | null; attempts_left: number }>(db, "record_pin_attempt", id, false);
      expect(r).toMatchObject({ locked_until: null, attempts_left: 5 - i });
    }
    const fifth = await call<{ locked_until: string }>(db, "record_pin_attempt", id, false);
    const mins1 = (new Date(fifth.locked_until).getTime() - Date.now()) / 60_000;
    expect(mins1).toBeGreaterThan(14);
    expect(mins1).toBeLessThan(16);
    for (let i = 0; i < 4; i++) await call(db, "record_pin_attempt", id, false);
    const tenth = await call<{ locked_until: string }>(db, "record_pin_attempt", id, false);
    const mins2 = (new Date(tenth.locked_until).getTime() - Date.now()) / 60_000;
    expect(mins2).toBeGreaterThan(29);
    expect(mins2).toBeLessThan(31);
    // success resets
    expect(await call(db, "record_pin_attempt", id, true)).toMatchObject({ locked_until: null, attempts_left: 5 });
  });

  it("set_organizer_pin signs out every organizer device", async () => {
    const id = await draft();
    await call(db, "set_organizer_pin", id, "x".repeat(40), null);
    const { rows } = await db.query<{ active: number }>(
      `select count(*)::int as active from organizer_session where outing_id = $1 and revoked_at is null`, [id]);
    expect(rows[0].active).toBe(0);
  });
});

describe("rate limiting", () => {
  it("allows up to the limit within the window", async () => {
    const key = `test:${Date.now()}`;
    const results = [];
    for (let i = 0; i < 4; i++) results.push(await call<boolean>(db, "hit_rate_limit", key, 3, 3600));
    expect(results).toEqual([true, true, true, false]);
  });
});
