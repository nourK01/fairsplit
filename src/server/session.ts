import "server-only";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { randomToken, sha256 } from "./crypto";
import { db } from "./db";
import { FsError } from "./errors";

const SESSION_DAYS = 60; // no PIN: a phone stays signed in through dinner and paying back
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isUuid = (s: string) => UUID.test(s);

const cookieName = (outingId: string) => `fs_org_${outingId.replace(/-/g, "")}`;

export function newSessionToken() {
  const token = randomToken();
  return {
    token,
    hash: sha256(token),
    expiresAt: new Date(Date.now() + SESSION_DAYS * 24 * 3600 * 1000),
  };
}

/** Only callable from a Server Action or Route Handler. */
export async function setOrganizerCookie(outingId: string, token: string) {
  (await cookies()).set(cookieName(outingId), token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_DAYS * 24 * 3600, // the DB expiry (sliding) is authoritative
  });
}

export async function createOrganizerSession(outingId: string) {
  const s = newSessionToken();
  const { error } = await db()
    .from("organizer_session")
    .insert({ outing_id: outingId, token_hash: s.hash, expires_at: s.expiresAt.toISOString() });
  if (error) throw new Error(error.message);
  await setOrganizerCookie(outingId, s.token);
}

/** The organizer session for this outing on this device, or null. Slides the expiry. */
export async function currentOrganizerSession(outingId: string): Promise<{ id: string } | null> {
  await connection(); // per-request: compares against the current time
  if (!isUuid(outingId)) return null;
  const token = (await cookies()).get(cookieName(outingId))?.value;
  if (!token) return null;
  const { data } = await db()
    .from("organizer_session")
    .select("id, last_seen_at")
    .eq("outing_id", outingId)
    .eq("token_hash", sha256(token))
    .is("revoked_at", null)
    .gt("expires_at", new Date().toISOString())
    .maybeSingle();
  if (!data) return null;
  if (Date.now() - new Date(data.last_seen_at).getTime() > 10 * 60 * 1000) {
    await db()
      .from("organizer_session")
      .update({
        last_seen_at: new Date().toISOString(),
        expires_at: new Date(Date.now() + SESSION_DAYS * 24 * 3600 * 1000).toISOString(),
      })
      .eq("id", data.id);
  }
  return { id: data.id };
}

export async function requireOrganizerPage(outingId: string) {
  const s = await currentOrganizerSession(outingId);
  if (!s) redirect(`/o/${outingId}/login`);
  return s;
}

export async function requireOrganizerAction(outingId: string) {
  const s = await currentOrganizerSession(outingId);
  if (!s) throw new FsError("UNAUTHORIZED");
  return s;
}

export async function clientIp(): Promise<string> {
  const h = await headers();
  return h.get("x-forwarded-for")?.split(",")[0]?.trim() || h.get("x-real-ip") || "unknown";
}

/** https://host of the current request, for building shareable links. */
export async function siteOrigin(): Promise<string> {
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
  return `${proto}://${host}`;
}
