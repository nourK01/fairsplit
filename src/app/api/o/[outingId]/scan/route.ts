import type { NextRequest } from "next/server";
import { connection } from "next/server";
import { rpc } from "@/server/db";
import { FsError } from "@/server/errors";
import { isUuid, requireOrganizerAction } from "@/server/session";

const MAX_BYTES = 1024 * 1024; // OCR.space free tier limit; the phone compresses first

/**
 * Organizer-only: send a receipt photo to OCR.space and return the raw text.
 * The image is never stored. If no API key is configured or OCR.space fails,
 * the client falls back to reading the photo on the phone itself.
 */
export async function POST(req: NextRequest, ctx: RouteContext<"/api/o/[outingId]/scan">) {
  await connection();
  const { outingId } = await ctx.params;

  // Same-origin only (cookie-authenticated POST).
  const origin = req.headers.get("origin");
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  if (!origin || !host || new URL(origin).host !== host) {
    return Response.json({ error: "forbidden" }, { status: 403 });
  }
  if (!isUuid(outingId)) return Response.json({ error: "not_found" }, { status: 404 });
  try {
    await requireOrganizerAction(outingId);
  } catch {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }

  const key = process.env.OCRSPACE_API_KEY;
  if (!key) return Response.json({ fallback: true, reason: "not_configured" }, { status: 503 });

  const allowed = await rpc<boolean>("hit_rate_limit", { p_key: `scan:${outingId}`, p_limit: 30, p_window_seconds: 3600 }).catch(
    () => true,
  );
  if (!allowed) return Response.json({ error: new FsError("RATE_LIMITED").message }, { status: 429 });

  const form = await req.formData().catch(() => null);
  const file = form?.get("image");
  if (!(file instanceof File) || !file.type.startsWith("image/")) {
    return Response.json({ error: "Send a photo of the receipt." }, { status: 400 });
  }
  if (file.size > MAX_BYTES) return Response.json({ error: "The photo is too large." }, { status: 413 });

  const body = new FormData();
  body.append("file", file, "receipt.jpg");
  body.append("OCREngine", "2"); // better on receipts; detects language automatically
  body.append("isTable", "true"); // keep each receipt row on one line
  body.append("scale", "true");
  body.append("detectOrientation", "true");

  try {
    const res = await fetch("https://api.ocr.space/parse/image", {
      method: "POST",
      headers: { apikey: key },
      body,
      signal: AbortSignal.timeout(25_000),
    });
    const json = (await res.json()) as {
      IsErroredOnProcessing?: boolean;
      ErrorMessage?: string[] | string;
      ParsedResults?: { ParsedText?: string }[];
    };
    const text = (json.ParsedResults ?? []).map((r) => r.ParsedText ?? "").join("\n").trim();
    if (!res.ok || json.IsErroredOnProcessing || !text) {
      return Response.json({ fallback: true, reason: "ocr_failed" }, { status: 502 });
    }
    return Response.json({ text, provider: "ocr.space" }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ fallback: true, reason: "ocr_unavailable" }, { status: 502 });
  }
}
