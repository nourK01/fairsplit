"use client";

import { useState } from "react";
import { dualText, lbpFor } from "@/lib/dual";
import { type Currency, formatMoney } from "@/lib/engine/money";
import { itemName } from "@/lib/names";
import type { BillData } from "@/server/state";
import { Button } from "../ui";

interface Props {
  bill: BillData;
  currency: Currency;
  title: string;
  name: string;
  lineNames: Record<string, string>;
  tipPercent: string;
  rate?: string | null;
}

function money(p: Props, s: string): string {
  return p.currency === "USD" ? dualText(BigInt(s), p.rate ?? null) : formatMoney(BigInt(s), p.currency);
}

function lines(p: Props): [string, string][] {
  const { bill, lineNames, tipPercent } = p;
  const m = (s: string) => money(p, s);
  const rows: [string, string][] = [];
  for (const i of bill.items) {
    rows.push([`${itemName(lineNames[i.lineId] ?? "Item")} × ${i.units}${i.sharedWith > 1 ? ` (shared by ${i.sharedWith})` : ""}`, m(i.amount)]);
  }
  rows.push(["—", ""]);
  rows.push(["Your items", m(bill.grossConsumption)]);
  if (BigInt(bill.discount) !== 0n) rows.push(["Discounts", m(bill.discount)]);
  if (BigInt(bill.chargesTotal) !== 0n) rows.push(["Service charge", m(bill.chargesTotal)]);
  rows.push([`Tip (${tipPercent}%)`, m(bill.tip)]);
  if (bill.isContributor) {
    rows.push(["Share of the birthday dinner", m(bill.birthdayShare)]);
    rows.push(["Share of the cake", m(bill.cakeShare)]);
  }
  if (BigInt(bill.rounding) !== 0n) rows.push(["Rounding", m(bill.rounding)]);
  return rows;
}

export function billText(p: Props): string {
  const rows = lines(p).filter(([l]) => l !== "—");
  return [
    `🎂 ${p.title}: ${p.name}'s bill`,
    ...rows.map(([l, v]) => `${l}: ${v}`),
    `TOTAL: ${money(p, p.bill.owes)}`,
    "(FairSplit)",
  ].join("\n");
}

/** Draws a clean, readable receipt image (PNG) on a canvas. */
function drawImage(p: Props): Promise<Blob | null> {
  const rows = lines(p);
  const W = 720;
  const pad = 48;
  const lineH = 44;
  const H = pad * 2 + 140 + rows.length * lineH + 150;
  const scale = 2;
  const canvas = document.createElement("canvas");
  canvas.width = W * scale;
  canvas.height = H * scale;
  const ctx = canvas.getContext("2d")!;
  ctx.scale(scale, scale);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = "#0B1F3A";
  ctx.fillRect(0, 0, W, 12);

  const font = (w: number, s: number) => `${w} ${s}px Inter, "Noto Sans Arabic", system-ui, sans-serif`;
  let y = pad + 24;
  ctx.fillStyle = "#2563EB";
  ctx.font = font(600, 22);
  ctx.fillText("FairSplit · final bill", pad, y);
  y += 44;
  ctx.fillStyle = "#0B1F3A";
  ctx.font = font(700, 32);
  ctx.fillText(`🎂 ${p.title}`.slice(0, 40), pad, y);
  y += 40;
  ctx.fillStyle = "#4B5565";
  ctx.font = font(400, 24);
  ctx.fillText(p.name, pad, y);
  y += 40;

  ctx.font = font(400, 24);
  for (const [label, value] of rows) {
    if (label === "—") {
      ctx.strokeStyle = "#E4E7EC";
      ctx.beginPath();
      ctx.moveTo(pad, y - 14);
      ctx.lineTo(W - pad, y - 14);
      ctx.stroke();
      y += 16;
      continue;
    }
    ctx.fillStyle = "#0B1F3A";
    ctx.textAlign = "left";
    ctx.fillText(label.length > 38 ? `${label.slice(0, 37)}…` : label, pad, y);
    ctx.textAlign = "right";
    ctx.fillText(value, W - pad, y);
    y += lineH;
  }
  ctx.fillStyle = "#EEF3FF";
  ctx.fillRect(pad - 16, y - 8, W - 2 * pad + 32, 72);
  ctx.fillStyle = "#0B1F3A";
  ctx.font = font(700, 30);
  ctx.textAlign = "left";
  ctx.fillText("TOTAL YOU OWE", pad, y + 40);
  ctx.textAlign = "right";
  ctx.fillText(formatMoney(BigInt(p.bill.owes), p.currency), W - pad, y + 40);
  const lbpTotal = p.currency === "USD" ? lbpFor(BigInt(p.bill.owes), p.rate ?? null) : null;
  if (lbpTotal !== null) {
    ctx.font = font(400, 22);
    ctx.fillStyle = "#4B5565";
    ctx.fillText(`≈ ${formatMoney(lbpTotal, "LBP")}`, W - pad, y + 72);
  }
  return new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
}

export function BillExport(props: Props) {
  const [msg, setMsg] = useState<string | null>(null);
  const total = money(props, props.bill.owes);
  const text = billText(props);

  async function copyTotal() {
    try {
      await navigator.clipboard.writeText(total);
      setMsg("Total copied.");
    } catch {
      setMsg(`Total: ${total}`);
    }
  }

  async function share() {
    if (navigator.share) {
      try {
        await navigator.share({ text });
        return;
      } catch {
        /* cancelled — fall through to WhatsApp */
      }
    }
    window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, "_blank", "noopener");
  }

  async function saveImage() {
    const blob = await drawImage(props);
    if (!blob) return setMsg("Couldn't create the image on this phone.");
    const file = new File([blob], "fairsplit-bill.png", { type: "image/png" });
    if (navigator.canShare?.({ files: [file] })) {
      try {
        await navigator.share({ files: [file] });
        return;
      } catch {
        /* fall back to download */
      }
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "fairsplit-bill.png";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    setMsg("Image saved.");
  }

  return (
    <div className="space-y-2 border-t border-gray-200 pt-4">
      <div className="grid grid-cols-3 gap-2">
        <Button variant="secondary" className="px-2 text-sm" onClick={copyTotal}>Copy total</Button>
        <Button variant="secondary" className="px-2 text-sm" onClick={share}>Share</Button>
        <Button variant="secondary" className="px-2 text-sm" onClick={saveImage}>Save image</Button>
      </div>
      {msg && <p className="text-center text-sm text-gray-600" aria-live="polite">{msg}</p>}
    </div>
  );
}
