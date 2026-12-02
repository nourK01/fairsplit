/**
 * Demo-film fixture: creates a fresh, invented birthday dinner in the FairSplit
 * database through the same Postgres functions the app uses, and publishes it.
 *
 *   node film/fixture.mjs           → writes film/.demo.json (git-ignored)
 *   node film/fixture.mjs --delete  → deletes the outing recorded there
 *
 * Everything here is made up: no real people, a typical Lebanese LBP receipt.
 * Nobody is joined and nothing is claimed — the film does that on camera.
 */
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const require = createRequire(`${root}package.json`);
const { createClient } = require("@supabase/supabase-js");
process.loadEnvFile(`${root}.env.local`);
const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SECRET_KEY, {
  auth: { persistSession: false },
});
const OUT = `${root}film/.demo.json`;
const sha = (s) => createHash("sha256").update(s).digest("hex");
const token = (n = 16) => randomBytes(n).toString("base64url");

async function rpc(fn, args) {
  const { data, error } = await db.rpc(fn, args);
  if (error) throw new Error(`${fn}: ${error.message} ${error.details ?? ""}`);
  return data;
}

if (process.argv.includes("--delete")) {
  const { outingId } = JSON.parse(readFileSync(OUT, "utf8"));
  const { error } = await db.from("outing").delete().eq("id", outingId);
  console.log(error ? `delete failed: ${error.message}` : `deleted demo outing ${outingId}`);
  process.exit(error ? 1 : 0);
}

const RATE = 89500; // LBP per USD, as printed on the receipt
const lbp = (usd) => usd * RATE;

const { outing_id: outingId } = await rpc("create_outing_draft", {
  p_slug: token(16),
  p_admin_key_hash: sha(token()),
  p_title: "Ali's 30th",
  p_date: new Date().toISOString().slice(0, 10),
  p_place: "Em Sherif",
  p_expected: 4,
  p_session_hash: sha(token()),
  p_session_expires: new Date(Date.now() + 86_400_000).toISOString(),
});

const person = (first, last, birthday = false) => ({
  first_name: first,
  last_name: last,
  nickname: "",
  display_name: `${first} ${last}`,
  name_key: `${first} ${last}`.toLowerCase(),
  is_birthday: birthday,
});
await rpc("save_setup_people", {
  p_outing: outingId,
  p_people: [person("Ali", "Hassan", true), person("Maya", "Khoury"), person("Omar", "Saleh"), person("Lina", "Haddad")],
  p_cake_amount: 3000, // $30 cake, bought separately
  p_cake_currency: "USD",
});
await rpc("set_exchange_rate", { p_outing: outingId, p_rate: String(RATE) });

// Prices are whole dollars at the printed rate, so each LBP line converts exactly.
const line = (name, category, quantity, usdEach) => ({
  name,
  category,
  quantity,
  orig_currency: "LBP",
  orig_unit_minor: String(lbp(usdEach)),
  orig_line_total_minor: String(lbp(usdEach) * quantity),
  line_total_minor: String(usdEach * 100 * quantity),
  conversion_residue: null,
  is_cake: false,
});
const lines = [
  line("Mixed Grill", "food", 2, 18),
  line("Fattoush", "food", 1, 6),
  line("Lemonade", "drink", 3, 4),
  line("Burger", "food", 1, 14),
  line("Shisha", "shisha", 1, 15),
];
const totalUsd = lines.reduce((s, l) => s + Number(l.line_total_minor), 0);
await rpc("save_receipt_draft", {
  p_outing: outingId,
  p_currency: "USD",
  p_printed_total: String(totalUsd),
  p_lines: lines,
  p_adjustments: [],
});
const totalLbp = lines.reduce((s, l) => s + Number(l.orig_line_total_minor), 0);
await db
  .from("receipt")
  .update({ printed_currency: "LBP", ocr_raw: { original: { currency: "LBP", printedTotal: String(totalLbp), adjustments: [] } } })
  .eq("outing_id", outingId);
await rpc("confirm_receipt", { p_outing: outingId });
await rpc("save_money_settings", { p_outing: outingId, p_tip_rate_bp: 1000, p_lbp_payment_unit: 1, p_rules: [] });

const adminKey = token(16);
await rpc("publish_outing", {
  p_outing: outingId,
  p_pin_hash: `none$${sha(token())}`,
  p_recovery_hash: `none$${sha(token())}`,
  p_admin_key_hash: sha(adminKey),
});
const { data } = await db.from("outing").select("public_slug").eq("id", outingId).single();

writeFileSync(OUT, JSON.stringify({ outingId, slug: data.public_slug, adminKey, createdAt: new Date().toISOString() }, null, 2));
console.log(`demo outing ready: ${outingId} — receipt ${totalLbp.toLocaleString("en")} LBP = $${(totalUsd / 100).toFixed(2)}`);
