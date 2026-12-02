"use server";

import { sameHash, sha256 } from "../crypto";
import { db, rpc } from "../db";
import { type ActionResult, FsError, failure } from "../errors";
import { clientIp, createOrganizerSession, isUuid } from "../session";

/**
 * Sign this phone in as the organizer using the private organizer link.
 * The link's key (128 random bits, kept in the URL fragment so it never
 * reaches server logs) is the only credential — no PIN.
 */
export async function organizerLogin(outingId: string, adminKey: string): Promise<ActionResult> {
  try {
    if (!isUuid(outingId) || !adminKey) throw new FsError("BAD_LINK");
    const allowed = await rpc<boolean>("hit_rate_limit", {
      p_key: `login:${await clientIp()}`,
      p_limit: 30,
      p_window_seconds: 3600,
    });
    if (!allowed) throw new FsError("RATE_LIMITED");
    const { data } = await db()
      .from("outing")
      .select("admin_key_hash, status")
      .eq("id", outingId)
      .maybeSingle();
    const row = data as { admin_key_hash: string; status: string } | null;
    if (!row || row.status === "draft" || !sameHash(sha256(adminKey), row.admin_key_hash)) {
      throw new FsError("BAD_LINK");
    }
    await createOrganizerSession(outingId);
    return { ok: true };
  } catch (e) {
    return failure(e);
  }
}
