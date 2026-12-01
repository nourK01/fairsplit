/**
 * Input shapes for the organizer setup wizard. Shared by the forms (for
 * hints) and the Server Actions (authoritative validation). Money travels as
 * decimal strings and is parsed exactly with parseMoney.
 */
import { z } from "zod";
import { type Currency, parseMoney } from "./engine/money";

export const currencySchema = z.enum(["USD", "LBP"]);
export const categorySchema = z.enum(["food", "drink", "shisha", "dessert", "other"]);
export const adjustmentKindSchema = z.enum(["tax", "service_charge", "discount", "printed_tip", "other"]);

export const detailsSchema = z.object({
  title: z.string().trim().min(1, "Give the outing a name.").max(120),
  celebrationDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date."),
  placeName: z.string().trim().max(120).default(""),
  expectedAttendees: z.coerce
    .number()
    .int("Use a whole number.")
    .min(1, "At least 1 person.")
    .max(100, "Up to 100 people."),
});
export type DetailsInput = z.infer<typeof detailsSchema>;

export const personSchema = z.object({
  id: z.uuid().optional(),
  firstName: z.string().trim().min(1, "First name is required.").max(60),
  lastName: z.string().trim().max(60).default(""),
  nickname: z.string().trim().max(40).default(""),
  isBirthday: z.boolean(),
});
export type PersonInput = z.infer<typeof personSchema>;

export const peopleSchema = z.object({
  people: z.array(personSchema).max(60),
  cake: z.string().trim(),
  cakeCurrency: currencySchema,
});
export type PeopleInput = z.infer<typeof peopleSchema>;

export const lineSchema = z.object({
  name: z.string().trim().min(1, "Item name is required.").max(120),
  category: categorySchema,
  quantity: z.number().int().min(1).max(999),
  unitPrice: z.string().trim().default(""),
  lineTotal: z.string().trim().min(1, "Line total is required."),
  currency: currencySchema,
  isCake: z.boolean().default(false),
});
export type LineInput = z.infer<typeof lineSchema>;

export const adjustmentSchema = z.object({
  kind: adjustmentKindSchema,
  label: z.string().trim().min(1).max(80),
  /** Always entered as a positive amount; discounts are negated on save. */
  amount: z.string().trim().min(1),
  includedInPrices: z.boolean().default(false),
  /** Split rule chosen on the Money step; kept when the receipt is re-saved. */
  rule: z.enum(["proportional", "equal"]).default("proportional"),
});
export type AdjustmentInput = z.infer<typeof adjustmentSchema>;

export const receiptSchema = z.object({
  currency: currencySchema,
  printedTotal: z.string().trim().default(""),
  lines: z.array(lineSchema).max(200),
  adjustments: z.array(adjustmentSchema).max(20),
});
export type ReceiptInput = z.infer<typeof receiptSchema>;

export const moneySchema = z.object({
  tipPercent: z.string().trim(),
  lbpPaymentUnit: z.union([z.literal(1), z.literal(1000), z.literal(5000), z.literal(10000)]),
  rules: z.array(z.object({ id: z.uuid(), rule: z.enum(["proportional", "equal"]) })).max(20),
});
export type MoneyInput = z.infer<typeof moneySchema>;

/** Parse a non-negative amount; null when invalid. */
export function toMinor(value: string, currency: Currency): bigint | null {
  if (value.trim() === "") return null;
  const v = parseMoney(value, currency);
  return v === null || v < 0n ? null : v;
}

/** "10" → 1000 bp, "12.5" → 1250 bp. Null when invalid. */
export function percentToBp(value: string): number | null {
  const m = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(value.trim());
  if (!m) return null;
  const bp = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0") || "0");
  return bp <= 10000 ? bp : null;
}

export function bpToPercent(bp: number): string {
  const whole = Math.floor(bp / 100);
  const frac = bp % 100;
  return frac === 0 ? String(whole) : `${whole}.${String(frac).padStart(2, "0").replace(/0$/, "")}`;
}

export function firstIssue(error: z.ZodError): string {
  return error.issues[0]?.message ?? "Please check the form.";
}
