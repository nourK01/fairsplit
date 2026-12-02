import "server-only";
import { cookies } from "next/headers";
import { connection } from "next/server";
import { randomToken, sha256 } from "./crypto";
import { db } from "./db";
import { FsError } from "./errors";

const GUEST_DAYS = 30;
const guestCookie = (outingId: string) => `fs_g_${outingId.replace(/-/g, "")}`;
const requestCookie = (outingId: string) => `fs_r_${outingId.replace(/-/g, "")}`;

const cookieOpts = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax" as const,
  path: "/",
};

export function newGuestToken() {
  const token = randomToken();
  return { token, hash: sha256(token), expiresAt: new Date(Date.now() + GUEST_DAYS * 24 * 3600 * 1000) };
}

export async function setGuestCookie(outingId: string, token: string) {
  (await cookies()).set(guestCookie(outingId), token, { ...cookieOpts, maxAge: GUEST_DAYS * 24 * 3600 });
}

/** The participant this device is signed in as for this outing, or null. */
export async function currentGuest(outingId: string): Promise<string | null> {
  await connection();
  const token = (await cookies()).get(guestCookie(outingId))?.value;
  if (!token) return null;
  const { data } = await db()
    .from("participant_session")
    .select("participant_id, participant!inner(outing_id, attended)")
    .eq("token_hash", sha256(token))
    .is("revoked_at", null)
    .gt("expires_at", new Date().toISOString())
    .eq("participant.outing_id", outingId)
    .maybeSingle();
  const row = data as unknown as { participant_id: string; participant: { attended: boolean } } | null;
  return row && row.participant.attended ? row.participant_id : null;
}

export async function requireGuest(outingId: string): Promise<string> {
  const id = await currentGuest(outingId);
  if (!id) throw new FsError("NOT_JOINED");
  return id;
}

// ---------------------------------------------------------------- "let me back in" requests
export async function setRequestCookie(outingId: string, nonce: string) {
  (await cookies()).set(requestCookie(outingId), nonce, { ...cookieOpts, maxAge: 24 * 3600 });
}

export async function getRequestNonce(outingId: string): Promise<string | null> {
  return (await cookies()).get(requestCookie(outingId))?.value ?? null;
}

export async function clearRequestCookie(outingId: string) {
  (await cookies()).delete(requestCookie(outingId));
}

/** Resolve a public guest link to its outing id (only for shared outings). */
export async function outingIdForSlug(slug: string): Promise<string> {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(slug)) throw new FsError("NOT_FOUND");
  const { data } = await db()
    .from("outing")
    .select("id")
    .eq("public_slug", slug)
    .in("status", ["open", "reopened", "finalized"])
    .maybeSingle();
  if (!data) throw new FsError("NOT_FOUND");
  return (data as { id: string }).id;
}
