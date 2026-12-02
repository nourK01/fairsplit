"use client";

import { useRef, useState } from "react";
import { type ParsedReceipt, parseReceiptText } from "@/lib/receipt-parser";
import { Button, Card, Notice } from "../ui";

const MAX_SIDE = 1600;
const MAX_BYTES = 950 * 1024;

/** Downscale + re-encode as JPEG under ~1 MB. Re-encoding also drops EXIF (location etc.). */
async function compress(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  for (const q of [0.85, 0.75, 0.6, 0.45]) {
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", q));
    if (blob && blob.size <= MAX_BYTES) return blob;
  }
  throw new Error("too_large");
}

async function readOnPhone(image: Blob, onProgress: (p: number) => void): Promise<string> {
  const { createWorker } = await import("tesseract.js");
  const worker = await createWorker("eng", 1, {
    logger: (m: { status: string; progress: number }) => {
      if (m.status === "recognizing text") onProgress(m.progress);
    },
  });
  try {
    const { data } = await worker.recognize(image);
    return data.text;
  } finally {
    await worker.terminate();
  }
}

export function ReceiptScanner({
  outingId,
  onResult,
  prominent = false,
}: {
  outingId: string;
  onResult: (r: ParsedReceipt) => void;
  prominent?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const library = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [photo, setPhoto] = useState<string | null>(null);
  const [showPhoto, setShowPhoto] = useState(false);
  const busy = status !== null;

  async function handle(file: File) {
    setError(null);
    try {
      setStatus("Preparing photo…");
      const image = await compress(file);
      if (photo) URL.revokeObjectURL(photo);
      setPhoto(URL.createObjectURL(image));

      setStatus("Reading the receipt…");
      let text = "";
      try {
        const body = new FormData();
        body.append("image", image, "receipt.jpg");
        const res = await fetch(`/api/o/${outingId}/scan`, { method: "POST", body });
        const json = (await res.json()) as { text?: string; fallback?: boolean; error?: string };
        if (res.ok && json.text) text = json.text;
        else if (!json.fallback) throw new Error(json.error ?? "scan_failed");
      } catch {
        /* fall through to on-phone reading */
      }
      if (!text) {
        setStatus("Reading on this phone… 0%");
        text = await readOnPhone(image, (p) => setStatus(`Reading on this phone… ${Math.round(p * 100)}%`));
      }

      const parsed = parseReceiptText(text);
      if (parsed.lines.length === 0) {
        setError("We couldn't find any items in this photo. Try again with the receipt flat and well lit, or type the items below.");
      } else {
        onResult(parsed);
      }
    } catch (e) {
      setError(
        (e as Error).message === "too_large"
          ? "That photo is too large to send. Try taking it again."
          : "Couldn't read this photo. Try again, or type the items below.",
      );
    } finally {
      setStatus(null);
    }
  }

  const onPick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (f) void handle(f);
  };

  return (
    <Card className={prominent ? "space-y-4 border-2 border-navy-900 p-5" : "space-y-3"}>
      {prominent ? (
        <div className="space-y-2 text-center">
          <p className="text-5xl" aria-hidden>🧾</p>
          <h2 className="text-xl font-semibold">Take a photo of the receipt</h2>
          <p className="text-gray-600">We read the items, prices and total for you. You just check them and confirm.</p>
        </div>
      ) : (
        <div>
          <h2 className="font-semibold">📷 Scan the receipt</h2>
          <p className="text-sm text-gray-600">Lay it flat in good light. We fill in the items, then you check them.</p>
        </div>
      )}
      {/* camera opens directly */}
      <input ref={input} type="file" accept="image/*" capture="environment" className="hidden" onChange={onPick} />
      {/* photo library / files */}
      <input ref={library} type="file" accept="image/*" className="hidden" onChange={onPick} />
      <Button className={prominent ? "h-14 w-full text-lg" : "w-full"} disabled={busy} onClick={() => input.current?.click()}>
        {busy ? status : photo ? "📷 Scan another photo" : "📷 Take a photo"}
      </Button>
      {!busy && (
        <Button variant="secondary" className="w-full" onClick={() => library.current?.click()}>
          Choose from photos
        </Button>
      )}
      {prominent && !busy && (
        <p className="text-center text-sm text-gray-600">Tip: lay it flat, in good light, with the whole receipt in the picture.</p>
      )}
      {photo && !busy && (
        <>
          <button type="button" className="text-sm font-medium text-blue-600" onClick={() => setShowPhoto((v) => !v)} aria-expanded={showPhoto}>
            {showPhoto ? "Hide photo ▴" : "Show photo to compare ▾"}
          </button>
          {showPhoto && (
            // eslint-disable-next-line @next/next/no-img-element -- local blob preview, never uploaded or stored
            <img src={photo} alt="Your receipt photo" className="max-h-[70vh] w-full rounded-[10px] border border-gray-200 object-contain" />
          )}
        </>
      )}
      {error && <Notice tone="warning">{error}</Notice>}
    </Card>
  );
}
