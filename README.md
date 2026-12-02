# FairSplit

**Live:** https://fairsplit-eight.vercel.app (Vercel, fra1)

Split birthday dinner bills fairly: each guest pays for what they ordered,
plus an equal share of the birthday guests' meals and the cake.

## Status

| Milestone | State |
|---|---|
| M0 Project skeleton, CI | ✅ (Supabase project + Vercel deploy still to connect) |
| M1 Calculation engine | ✅ `src/lib/engine` — 39 tests incl. property tests over 10,000 random outings |
| M2 Schema, RLS, transactional RPCs | ✅ (`supabase/`) — 14 DB tests on PGlite; migrations 1–3 applied to Supabase project `jxzgvhyubhrjfszfvgpk` (Frankfurt) via SQL Editor on 2026-12-01; 7 live tests pass (`npm run test:live`: real concurrent races, public-key lockout) |
| M3 Organizer setup flow | ⏳ next |

## Database

`supabase/migrations` holds the schema and the claim/share functions.

- RLS on every table with no policies: browsers can't touch the database;
  only the server (service role) can, through the functions.
- Every write locks its outing row, so writes to one outing run one at a
  time (no lost updates, no double allocation, no deadlocks), and
  `receipt_line` CHECK constraints enforce
  `reserved + allocated ≤ quantity` as a second safety net.
- Functions: `claim_units`, `create_share`, `respond_share`, `cancel_share`,
  `acknowledge_assignment`, `organizer_assign`, `organizer_release`,
  `expire_stale_allocations`, `line_invariant_violations`.
- Tests run the real migrations in PGlite (Postgres in WASM), no Docker needed.
- Hosted project: `jxzgvhyubhrjfszfvgpk`. All three migrations were applied by hand
  in the SQL Editor, so when the CLI is linked, first mark them applied:
  `supabase migration repair --status applied 20261201000001 20261201000002 20261201000003`.
- Local secrets: copy `.env.example` to `.env.local` and fill in the keys.

## Calculation engine

`src/lib/engine` is pure TypeScript with no dependencies, shared by server
(authoritative) and client (instant estimates).

- All money is `bigint` minor units: USD cents, whole LBP. No floats.
- `apportion()` splits any amount exactly (largest remainder, deterministic
  tie-break), so shares always add up to the total.
- `computeOuting()` runs: line → shared portions → discounts → taxes/service
  → additional tip (on net consumption, cake excluded) → birthday pool and
  cake split among contributors → LBP payment-unit rounding. It asserts
  `Σ owes + unclaimed = restaurant total + tip + cake + rounding surplus`.
- Exchange rates are exact rationals typed in by the organizer
  (`SUGGESTED_LBP_PER_USD = 89000` is only a pre-filled suggestion).

## Scripts

```bash
npm run dev        # local app
npm test           # engine tests
npm run typecheck
npm run lint
```
