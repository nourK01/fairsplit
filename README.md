# FairSplit

Split birthday dinner bills fairly: each guest pays for what they ordered,
plus an equal share of the birthday guests' meals and the cake.

## Status

| Milestone | State |
|---|---|
| M0 Project skeleton, CI | ✅ (Supabase project + Vercel deploy still to connect) |
| M1 Calculation engine | ✅ `src/lib/engine` — 39 tests incl. property tests over 10,000 random outings |
| M2 Schema, RLS, transactional RPCs | ⏳ next |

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
