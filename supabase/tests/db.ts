import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";

const MIGRATIONS = join(__dirname, "..", "migrations");

/**
 * Fresh in-memory Postgres with all migrations applied, mimicking Supabase:
 * the roles exist and have NO default privileges, so missing grants fail here
 * exactly as they would on a hosted project. Afterwards the session runs as
 * service_role (like our server), not as a superuser.
 */
export async function freshDb(): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(`
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin bypassrls;
  `);
  for (const file of readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort()) {
    await db.exec(readFileSync(join(MIGRATIONS, file), "utf8"));
  }
  await db.exec(`set role service_role`);
  return db;
}

/** Run a statement as another role, then switch back to service_role. */
export async function asRole<T>(db: PGlite, role: string, fn: () => Promise<T>): Promise<T> {
  await db.exec(`reset role; set role ${role}`);
  try {
    return await fn();
  } finally {
    await db.exec(`reset role; set role service_role`);
  }
}

let counter = 0;
const uid = () => `${Date.now().toString(36)}${(counter++).toString(36)}`.padEnd(22, "x");

export interface Fixture {
  outing: string;
  receipt: string;
  people: Record<string, string>;
  lines: Record<string, string>;
}

/**
 * Seed an open outing with a confirmed receipt.
 * lines: name → quantity (prices don't matter to allocation logic).
 */
export async function seed(
  db: PGlite,
  opts: { people: string[]; lines: Record<string, number>; cake?: string; status?: string; receiptStatus?: string },
): Promise<Fixture> {
  const {
    rows: [o],
  } = await db.query<{ id: string }>(
    `insert into outing(public_slug, admin_key_hash, title, celebration_date, expected_attendees, status)
     values ($1, 'h', 'Test', current_date, 15, $2) returning id`,
    [uid(), opts.status ?? "open"],
  );
  const {
    rows: [r],
  } = await db.query<{ id: string }>(
    `insert into receipt(outing_id, status) values ($1, $2) returning id`,
    [o.id, opts.receiptStatus ?? "confirmed"],
  );
  const people: Record<string, string> = {};
  for (const name of opts.people) {
    const {
      rows: [p],
    } = await db.query<{ id: string }>(
      `insert into participant(outing_id, first_name, display_name, name_key, source)
       values ($1, $2, $2, lower($2), 'prefilled') returning id`,
      [o.id, name],
    );
    people[name] = p.id;
  }
  const lines: Record<string, string> = {};
  let pos = 0;
  const all = { ...opts.lines, ...(opts.cake ? { [opts.cake]: 1 } : {}) };
  for (const [name, qty] of Object.entries(all)) {
    const {
      rows: [l],
    } = await db.query<{ id: string }>(
      `insert into receipt_line(receipt_id, position, name, quantity, orig_currency,
                                orig_line_total_minor, line_total_minor, is_cake)
       values ($1, $2, $3, $4, 'USD', 1000, 1000, $5) returning id`,
      [r.id, pos++, name, qty, name === opts.cake],
    );
    lines[name] = l.id;
  }
  return { outing: o.id, receipt: r.id, people, lines };
}

/** Call a SQL function with positional args and return its jsonb/int result. */
export async function call<T = Record<string, unknown>>(
  db: PGlite,
  fn: string,
  ...args: unknown[]
): Promise<T> {
  const placeholders = args.map((_, i) => `$${i + 1}`).join(", ");
  const { rows } = await db.query<{ r: T }>(`select ${fn}(${placeholders}) as r`, args);
  return rows[0].r;
}

/** Expect a call to fail with FS_<code>. */
export async function failsWith(promise: Promise<unknown>, code: string) {
  try {
    await promise;
  } catch (e) {
    const msg = (e as Error).message;
    if (msg !== `FS_${code}`) throw new Error(`expected FS_${code}, got: ${msg}`);
    return;
  }
  throw new Error(`expected FS_${code}, but the call succeeded`);
}

export async function lineState(db: PGlite, lineId: string) {
  const {
    rows: [l],
  } = await db.query<{ quantity: number; reserved_units: number; allocated_units: number }>(
    `select quantity, reserved_units, allocated_units from receipt_line where id = $1`,
    [lineId],
  );
  return { ...l, available: l.quantity - l.reserved_units - l.allocated_units };
}

export async function violations(db: PGlite, outing: string) {
  const { rows } = await db.query(`select * from line_invariant_violations($1)`, [outing]);
  return rows;
}

let idem = 0;
export const key = () => `idem-${Date.now()}-${idem++}`;
