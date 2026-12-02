import type { PGlite } from "@electric-sql/pglite";
import fc from "fast-check";
import { beforeAll, describe, expect, it } from "vitest";
import { asRole, call, failsWith, freshDb, key, lineState, seed, violations } from "./db";

let db: PGlite;
beforeAll(async () => {
  db = await freshDb();
}, 60_000);

describe("schema", () => {
  it("enables row-level security on every table", async () => {
    const { rows } = await db.query<{ tablename: string }>(
      `select tablename from pg_tables where schemaname = 'public' and not rowsecurity`,
    );
    expect(rows).toEqual([]);
  });

  it("runs these tests as service_role, not a superuser", async () => {
    const { rows } = await db.query<{ current_user: string }>(`select current_user`);
    expect(rows[0].current_user).toBe("service_role");
  });

  it("locks the browser roles out of every table and function", async () => {
    const f = await seed(db, { people: ["a"], lines: { x: 1 } });
    for (const role of ["anon", "authenticated"]) {
      await asRole(db, role, async () => {
        await expect(db.query(`select * from outing`)).rejects.toThrow(/permission denied/);
        await expect(db.query(`select * from participant`)).rejects.toThrow(/permission denied/);
        await expect(
          db.query(`select claim_units($1, $2, $3, 1, 'idem-anon-1')`, [f.outing, f.people.a, f.lines.x]),
        ).rejects.toThrow(/permission denied/);
      });
    }
  });

  it("deleting an outing cascades through its audit log", async () => {
    const f = await seed(db, { people: ["a"], lines: { x: 1 } });
    await call(db, "claim_units", f.outing, f.people.a, f.lines.x, 1, key());
    await db.query(`delete from outing where id = $1`, [f.outing]);
    const { rows } = await db.query(`select 1 from audit_event where outing_id = $1`, [f.outing]);
    expect(rows).toEqual([]);
  });

  it("keeps the audit log append-only", async () => {
    const f = await seed(db, { people: ["a"], lines: { x: 1 } });
    await call(db, "claim_units", f.outing, f.people.a, f.lines.x, 1, key());
    // Layer 1: the server role has no UPDATE/DELETE privilege on the log.
    await expect(db.query(`update audit_event set action = 'x'`)).rejects.toThrow(/permission denied/);
    await expect(db.query(`delete from audit_event`)).rejects.toThrow(/permission denied/);
    // Layer 2: even a superuser is stopped by the trigger.
    await asRole(db, "postgres", async () => {
      await expect(db.query(`update audit_event set action = 'x'`)).rejects.toThrow(/append-only/);
      await expect(db.query(`delete from audit_event`)).rejects.toThrow(/append-only/);
    });
  });

  it("rejects a line whose counters would exceed its quantity", async () => {
    const f = await seed(db, { people: ["a"], lines: { x: 1 } });
    await expect(
      db.query(`update receipt_line set allocated_units = 2 where id = $1`, [f.lines.x]),
    ).rejects.toThrow(/receipt_line_units_invariant/);
  });
});

describe("claim_units (the −/+ stepper)", () => {
  it("claims, unclaims and reports availability", async () => {
    const f = await seed(db, { people: ["maya"], lines: { chicken: 2 } });
    const r1 = await call(db, "claim_units", f.outing, f.people.maya, f.lines.chicken, 1, key());
    expect(r1).toMatchObject({ units: 1, available: 1 });
    const r2 = await call(db, "claim_units", f.outing, f.people.maya, f.lines.chicken, 1, key());
    expect(r2).toMatchObject({ units: 2, available: 0 });
    await failsWith(call(db, "claim_units", f.outing, f.people.maya, f.lines.chicken, 1, key()), "SOLD_OUT");
    const r3 = await call(db, "claim_units", f.outing, f.people.maya, f.lines.chicken, -2, key());
    expect(r3).toMatchObject({ units: 0, available: 2 });
    await failsWith(
      call(db, "claim_units", f.outing, f.people.maya, f.lines.chicken, -1, key()),
      "NEGATIVE_UNITS",
    );
    expect(await violations(db, f.outing)).toEqual([]);
  });

  it("only one person gets the last lemonade", async () => {
    const f = await seed(db, { people: ["omar", "lina"], lines: { lemonade: 1 } });
    await call(db, "claim_units", f.outing, f.people.omar, f.lines.lemonade, 1, key());
    await failsWith(
      call(db, "claim_units", f.outing, f.people.lina, f.lines.lemonade, 1, key()),
      "SOLD_OUT",
    );
    expect(await lineState(db, f.lines.lemonade)).toMatchObject({ allocated_units: 1, available: 0 });
  });

  it("is idempotent: a retried request has one effect and the same answer", async () => {
    const f = await seed(db, { people: ["a"], lines: { x: 3 } });
    const k = key();
    const first = await call(db, "claim_units", f.outing, f.people.a, f.lines.x, 1, k);
    const retry = await call(db, "claim_units", f.outing, f.people.a, f.lines.x, 1, k);
    expect(retry).toEqual(first);
    expect(await lineState(db, f.lines.x)).toMatchObject({ allocated_units: 1 });
  });

  it("refuses closed outings, draft receipts, the cake line and outsiders", async () => {
    const closed = await seed(db, { people: ["a"], lines: { x: 1 }, status: "finalized" });
    await failsWith(
      call(db, "claim_units", closed.outing, closed.people.a, closed.lines.x, 1, key()),
      "OUTING_NOT_OPEN",
    );
    const draft = await seed(db, { people: ["a"], lines: { x: 1 }, receiptStatus: "draft" });
    await failsWith(
      call(db, "claim_units", draft.outing, draft.people.a, draft.lines.x, 1, key()),
      "RECEIPT_NOT_CONFIRMED",
    );
    const cake = await seed(db, { people: ["a"], lines: {}, cake: "cake" });
    await failsWith(
      call(db, "claim_units", cake.outing, cake.people.a, cake.lines.cake, 1, key()),
      "CAKE_LINE",
    );
    const other = await seed(db, { people: ["b"], lines: { y: 1 } });
    await failsWith(
      call(db, "claim_units", other.outing, closed.people.a, other.lines.y, 1, key()),
      "NOT_PARTICIPANT",
    );
    // a line from another outing is invisible
    await failsWith(
      call(db, "claim_units", other.outing, other.people.b, closed.lines.x, 1, key()),
      "NOT_FOUND",
    );
  });
});

describe("shared items", () => {
  it("reserves on request, allocates when everyone accepts", async () => {
    const f = await seed(db, { people: ["omar", "lina", "maya"], lines: { shisha: 1 } });
    const s = await call<{ allocation_id: string }>(
      db, "create_share", f.outing, f.people.omar, f.lines.shisha, 1,
      [f.people.omar, f.people.lina], key(),
    );
    expect(await lineState(db, f.lines.shisha)).toMatchObject({ reserved_units: 1, available: 0 });
    // nobody else can grab the reserved shisha
    await failsWith(call(db, "claim_units", f.outing, f.people.maya, f.lines.shisha, 1, key()), "SOLD_OUT");
    // an outsider can't answer
    await failsWith(
      call(db, "respond_share", f.outing, f.people.maya, s.allocation_id, true, key()),
      "NOT_MEMBER",
    );
    const r = await call(db, "respond_share", f.outing, f.people.lina, s.allocation_id, true, key());
    expect(r).toMatchObject({ status: "confirmed" });
    expect(await lineState(db, f.lines.shisha)).toMatchObject({ reserved_units: 0, allocated_units: 1 });
    expect(await violations(db, f.outing)).toEqual([]);
  });

  it("a decline keeps the hold until the initiator cancels", async () => {
    const f = await seed(db, { people: ["a", "b"], lines: { x: 2 } });
    const s = await call<{ allocation_id: string }>(
      db, "create_share", f.outing, f.people.a, f.lines.x, 2, [f.people.a, f.people.b], key(),
    );
    const r = await call(db, "respond_share", f.outing, f.people.b, s.allocation_id, false, key());
    expect(r).toMatchObject({ status: "rejected" });
    expect(await lineState(db, f.lines.x)).toMatchObject({ reserved_units: 2 });
    await failsWith(call(db, "cancel_share", f.outing, f.people.b, s.allocation_id, key()), "NOT_INITIATOR");
    await call(db, "cancel_share", f.outing, f.people.a, s.allocation_id, key());
    expect(await lineState(db, f.lines.x)).toMatchObject({ reserved_units: 0, available: 2 });
  });

  it("expires stale requests and releases their units", async () => {
    const f = await seed(db, { people: ["a", "b"], lines: { x: 1 } });
    const s = await call<{ allocation_id: string }>(
      db, "create_share", f.outing, f.people.a, f.lines.x, 1, [f.people.a, f.people.b], key(),
    );
    await db.query(`update allocation set expires_at = now() - interval '1 minute' where id = $1`, [
      s.allocation_id,
    ]);
    expect(await call<number>(db, "expire_stale_allocations", f.outing)).toBe(1);
    expect(await lineState(db, f.lines.x)).toMatchObject({ reserved_units: 0, available: 1 });
    await failsWith(
      call(db, "respond_share", f.outing, f.people.b, s.allocation_id, true, key()),
      "NOT_PENDING",
    );
  });

  it("validates members", async () => {
    const f = await seed(db, { people: ["a", "b", "c"], lines: { x: 1 } });
    await failsWith(
      call(db, "create_share", f.outing, f.people.a, f.lines.x, 1, [f.people.b, f.people.c], key()),
      "INITIATOR_NOT_MEMBER",
    );
    await failsWith(
      call(db, "create_share", f.outing, f.people.a, f.lines.x, 1, [f.people.a], key()),
      "INVALID_MEMBERS",
    );
    await failsWith(
      call(db, "create_share", f.outing, f.people.a, f.lines.x, 1, [f.people.a, f.people.a], key()),
      "INVALID_MEMBERS",
    );
  });

  it("a change to a confirmed share swaps in atomically once everyone agrees", async () => {
    const f = await seed(db, { people: ["a", "b", "c"], lines: { platter: 2 } });
    const s = await call<{ allocation_id: string }>(
      db, "create_share", f.outing, f.people.a, f.lines.platter, 1, [f.people.a, f.people.b], key(),
    );
    await call(db, "respond_share", f.outing, f.people.b, s.allocation_id, true, key());

    // b proposes adding c and a second unit
    const change = await call<{ allocation_id: string }>(
      db, "create_share", f.outing, f.people.b, f.lines.platter, 2,
      [f.people.a, f.people.b, f.people.c], key(), s.allocation_id,
    );
    expect(await lineState(db, f.lines.platter)).toMatchObject({ allocated_units: 1, reserved_units: 1 });
    await failsWith(
      call(db, "create_share", f.outing, f.people.a, f.lines.platter, 1,
           [f.people.a, f.people.c], key(), s.allocation_id),
      "CHANGE_ALREADY_PROPOSED",
    );
    await call(db, "respond_share", f.outing, f.people.a, change.allocation_id, true, key());
    await call(db, "respond_share", f.outing, f.people.c, change.allocation_id, true, key());

    expect(await lineState(db, f.lines.platter)).toMatchObject({ allocated_units: 2, reserved_units: 0 });
    const { rows } = await db.query<{ status: string }>(`select status from allocation where id = $1`, [
      s.allocation_id,
    ]);
    expect(rows[0].status).toBe("canceled");
    expect(await violations(db, f.outing)).toEqual([]);
  });
});

describe("organizer actions", () => {
  it("assigns for absent guests with a visible label, and releases with a reason", async () => {
    const f = await seed(db, { people: ["karim", "maya"], lines: { fries: 2 } });
    const a = await call<{ allocation_id: string; status: string }>(
      db, "organizer_assign", f.outing, f.lines.fries, 2, [f.people.karim, f.people.maya], key(),
    );
    expect(a.status).toBe("organizer_assigned");
    const { rows } = await db.query<{ response: string }>(
      `select response from allocation_member where allocation_id = $1`,
      [a.allocation_id],
    );
    expect(rows.map((r) => r.response)).toEqual(["assigned", "assigned"]);

    await call(db, "acknowledge_assignment", f.outing, f.people.maya, a.allocation_id, false, key());
    const { rows: disputed } = await db.query<{ response: string }>(
      `select response from allocation_member where allocation_id = $1 and participant_id = $2`,
      [a.allocation_id, f.people.maya],
    );
    expect(disputed[0].response).toBe("disputed");

    await failsWith(call(db, "organizer_release", f.outing, a.allocation_id, "", key()), "REASON_REQUIRED");
    await call(db, "organizer_release", f.outing, a.allocation_id, "Maya disputed it", key());
    expect(await lineState(db, f.lines.fries)).toMatchObject({ allocated_units: 0, available: 2 });

    const { rows: audit } = await db.query<{ action: string }>(
      `select action from audit_event where outing_id = $1 order by id`,
      [f.outing],
    );
    expect(audit.map((r) => r.action)).toEqual([
      "assignment.created",
      "assignment.disputed",
      "allocation.released",
    ]);
  });
});

describe("random operation sequences", () => {
  it("never break the quantity invariant", async () => {
    const opArb = fc.record({
      op: fc.constantFrom("claim", "unclaim", "share", "accept", "decline", "cancel", "assign", "release"),
      who: fc.nat(3),
      line: fc.nat(2),
      units: fc.integer({ min: 1, max: 3 }),
      other: fc.nat(3),
      pick: fc.nat(20),
    });
    const tally: Record<string, number> = {};
    await fc.assert(
      fc.asyncProperty(fc.array(opArb, { minLength: 5, maxLength: 40 }), async (ops) => {
        const f = await seed(db, { people: ["p0", "p1", "p2", "p3"], lines: { l0: 1, l1: 2, l2: 4 } });
        const people = Object.values(f.people);
        const lines = Object.values(f.lines);
        const shares: string[] = [];
        for (const o of ops) {
          const who = people[o.who];
          const line = lines[o.line];
          const target = shares[o.pick % Math.max(shares.length, 1)];
          try {
            switch (o.op) {
              case "claim":
                await call(db, "claim_units", f.outing, who, line, o.units, key());
                break;
              case "unclaim":
                await call(db, "claim_units", f.outing, who, line, -1, key());
                break;
              case "share": {
                const members = [...new Set([who, people[o.other]])];
                const r = await call<{ allocation_id: string }>(
                  db, "create_share", f.outing, who, line, o.units, members, key(),
                );
                shares.push(r.allocation_id);
                break;
              }
              case "accept":
              case "decline":
                if (target) await call(db, "respond_share", f.outing, who, target, o.op === "accept", key());
                break;
              case "cancel":
                if (target) await call(db, "cancel_share", f.outing, who, target, key());
                break;
              case "assign":
                await call(db, "organizer_assign", f.outing, line, o.units, [who], key());
                break;
              case "release":
                if (target) await call(db, "organizer_release", f.outing, target, "test release", key());
                break;
            }
            tally[`${o.op}:ok`] = (tally[`${o.op}:ok`] ?? 0) + 1;
          } catch (e) {
            // Business-rule refusals are expected; anything else is a bug.
            if (!(e as Error).message.startsWith("FS_")) throw e;
          }
        }
        expect(await violations(db, f.outing)).toEqual([]);
      }),
      // Fixed seed: the same 150 random sequences every run, so the activity
      // guard below can't fail by luck and any failure is reproducible.
      { numRuns: 150, seed: 20261202 },
    );
    // Guard against a vacuous test: every kind of operation must have succeeded often.
    for (const op of ["claim", "unclaim", "share", "accept", "decline", "cancel", "assign", "release"]) {
      expect(tally[`${op}:ok`] ?? 0, op).toBeGreaterThanOrEqual(3);
    }
  }, 120_000);
});
