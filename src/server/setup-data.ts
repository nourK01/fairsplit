import "server-only";
import { notFound } from "next/navigation";
import type { Currency } from "@/lib/engine/money";
import { db, must } from "./db";
import { isUuid } from "./session";

/** Everything the setup wizard shows. Money is minor units as strings (bigint-safe). */
export interface SetupData {
  outing: {
    id: string;
    publicSlug: string;
    title: string;
    celebrationDate: string;
    placeName: string;
    expectedAttendees: number;
    status: "draft" | "open" | "finalized" | "reopened" | "archived";
    accountingCurrency: Currency;
    tipRateBp: number;
    cakeAmountMinor: string;
    cakeCurrency: Currency;
    cakeSource: "separate" | "receipt_line" | "none";
    lbpPaymentUnit: number;
  };
  people: {
    id: string;
    firstName: string;
    lastName: string;
    nickname: string;
    displayName: string;
    isBirthday: boolean;
  }[];
  receipt: {
    status: "draft" | "confirmed";
    printedTotalMinor: string | null;
    /** What the receipt is printed in, and its printed amounts in that currency. */
    printedCurrency: Currency | null;
    original: { currency: Currency; printedTotal: string | null; adjustments: string[] } | null;
    lines: {
      id: string;
      name: string;
      category: "food" | "drink" | "shisha" | "dessert" | "other";
      quantity: number;
      origCurrency: Currency;
      origUnitMinor: string | null;
      origLineTotalMinor: string;
      lineTotalMinor: string;
      isCake: boolean;
    }[];
    adjustments: {
      id: string;
      kind: "tax" | "service_charge" | "discount" | "printed_tip" | "other";
      label: string;
      amountMinor: string;
      treatment: "additive" | "included_in_prices";
      rule: "proportional" | "equal" | "manual";
    }[];
  };
  /** Active rate "LBP per 1 USD" as an exact decimal string, or null. */
  rate: string | null;
}

export async function loadSetup(outingId: string): Promise<SetupData> {
  if (!isUuid(outingId)) notFound();
  const o = await must(
    db()
      .from("outing")
      .select(
        "id, public_slug, title, celebration_date, place_name, expected_attendees, status, " +
          "accounting_currency, tip_rate_bp, cake_amount_minor::text, cake_currency, cake_source, " +
          "lbp_payment_unit::int",
      )
      .eq("id", outingId)
      .maybeSingle(),
  );
  if (!o) notFound();
  const row = o as unknown as Record<string, unknown>;

  const [people, receipt, rate] = await Promise.all([
    must(
      db()
        .from("participant")
        .select("id, first_name, last_name, nickname, display_name, is_birthday")
        .eq("outing_id", outingId)
        .order("created_at"),
    ),
    must(
      db()
        .from("receipt")
        .select("id, status, printed_total_minor::text, printed_currency, ocr_raw")
        .eq("outing_id", outingId)
        .single(),
    ),
    must(
      db()
        .from("exchange_rate")
        .select("rate::text")
        .eq("outing_id", outingId)
        .is("superseded_at", null)
        .maybeSingle(),
    ),
  ]);
  const rec = receipt as unknown as {
    id: string;
    status: "draft" | "confirmed";
    printed_total_minor: string | null;
    printed_currency: Currency | null;
    ocr_raw: { original?: { currency: Currency; printedTotal: string | null; adjustments: string[] } } | null;
  };

  const [lines, adjustments] = await Promise.all([
    must(
      db()
        .from("receipt_line")
        .select(
          "id, name, category, quantity, orig_currency, orig_unit_minor::text, " +
            "orig_line_total_minor::text, line_total_minor::text, is_cake",
        )
        .eq("receipt_id", rec.id)
        .order("position"),
    ),
    must(
      db()
        .from("receipt_adjustment")
        .select("id, kind, label, amount_minor::text, treatment, rule")
        .eq("receipt_id", rec.id)
        .order("position"),
    ),
  ]);

  return {
    outing: {
      id: row.id as string,
      publicSlug: row.public_slug as string,
      title: row.title as string,
      celebrationDate: row.celebration_date as string,
      placeName: row.place_name as string,
      expectedAttendees: row.expected_attendees as number,
      status: row.status as SetupData["outing"]["status"],
      accountingCurrency: row.accounting_currency as Currency,
      tipRateBp: row.tip_rate_bp as number,
      cakeAmountMinor: row.cake_amount_minor as string,
      cakeCurrency: row.cake_currency as Currency,
      cakeSource: row.cake_source as SetupData["outing"]["cakeSource"],
      lbpPaymentUnit: row.lbp_payment_unit as number,
    },
    people: (people as unknown as Record<string, unknown>[]).map((p) => ({
      id: p.id as string,
      firstName: p.first_name as string,
      lastName: p.last_name as string,
      nickname: p.nickname as string,
      displayName: p.display_name as string,
      isBirthday: p.is_birthday as boolean,
    })),
    receipt: {
      status: rec.status,
      printedTotalMinor: rec.printed_total_minor,
      printedCurrency: rec.printed_currency,
      original: rec.ocr_raw?.original ?? null,
      lines: (lines as unknown as Record<string, unknown>[]).map((l) => ({
        id: l.id as string,
        name: l.name as string,
        category: l.category as SetupData["receipt"]["lines"][number]["category"],
        quantity: l.quantity as number,
        origCurrency: l.orig_currency as Currency,
        origUnitMinor: l.orig_unit_minor as string | null,
        origLineTotalMinor: l.orig_line_total_minor as string,
        lineTotalMinor: l.line_total_minor as string,
        isCake: l.is_cake as boolean,
      })),
      adjustments: (adjustments as unknown as Record<string, unknown>[]).map((a) => ({
        id: a.id as string,
        kind: a.kind as SetupData["receipt"]["adjustments"][number]["kind"],
        label: a.label as string,
        amountMinor: a.amount_minor as string,
        treatment: a.treatment as "additive" | "included_in_prices",
        rule: a.rule as "proportional" | "equal" | "manual",
      })),
    },
    rate: (rate as { rate: string } | null)?.rate ?? null,
  };
}

/** Public, guest-safe view of an outing by its link slug. */
export async function loadPublicOuting(slug: string) {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(slug)) return null;
  const { data } = await db()
    .from("outing")
    .select("title, celebration_date, place_name, status")
    .eq("public_slug", slug)
    .in("status", ["open", "reopened", "finalized"])
    .maybeSingle();
  return data as { title: string; celebration_date: string; place_name: string; status: string } | null;
}
