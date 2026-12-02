"use server";

import { z } from "zod";
import { cleanName, displayName, nameKey } from "@/lib/names";
import { randomToken, sha256 } from "../crypto";
import { rpc } from "../db";
import { type ActionResult, FsError, failure } from "../errors";
import {
  clearRequestCookie,
  getRequestNonce,
  newGuestToken,
  outingIdForSlug,
  requireGuest,
  setGuestCookie,
  setRequestCookie,
} from "../guest-session";
import { clientIp } from "../session";

const uuid = z.uuid();
const idem = z.string().min(8).max(80);

async function limited(bucket: string, limit = 120) {
  const ok = await rpc<boolean>("hit_rate_limit", {
    p_key: `${bucket}:${await clientIp()}`,
    p_limit: limit,
    p_window_seconds: 600,
  });
  if (!ok) throw new FsError("RATE_LIMITED");
}

// ---------------------------------------------------------------- joining

export async function joinAsExisting(slug: string, participantId: string): Promise<ActionResult> {
  try {
    if (!uuid.safeParse(participantId).success) throw new FsError("NOT_FOUND");
    await limited("join", 30);
    const outingId = await outingIdForSlug(slug);
    const t = newGuestToken();
    await rpc("guest_join_existing", {
      p_outing: outingId,
      p_participant: participantId,
      p_session_hash: t.hash,
      p_expires: t.expiresAt.toISOString(),
    });
    await setGuestCookie(outingId, t.token);
    return { ok: true };
  } catch (e) {
    return failure(e);
  }
}

const newGuestSchema = z.object({
  firstName: z.string().trim().min(1, "Enter your first name.").max(60),
  lastName: z.string().trim().min(1, "Enter your last name.").max(60),
  nickname: z.string().trim().max(40).default(""),
});

export async function joinAsNew(slug: string, input: z.input<typeof newGuestSchema>): Promise<ActionResult> {
  const parsed = newGuestSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Check your name." };
  const { firstName, lastName, nickname } = parsed.data;
  try {
    await limited("join", 30);
    const outingId = await outingIdForSlug(slug);
    const t = newGuestToken();
    await rpc("guest_join_new", {
      p_outing: outingId,
      p_first: cleanName(firstName),
      p_last: cleanName(lastName),
      p_nickname: cleanName(nickname),
      p_display: displayName(firstName, lastName, nickname),
      p_name_key: nameKey(firstName, lastName),
      p_session_hash: t.hash,
      p_expires: t.expiresAt.toISOString(),
    });
    await setGuestCookie(outingId, t.token);
    return { ok: true };
  } catch (e) {
    return failure(e);
  }
}

/** Lost access to your name: ask the organizer to let this device in. */
export async function requestAccess(slug: string, participantId: string): Promise<ActionResult> {
  try {
    if (!uuid.safeParse(participantId).success) throw new FsError("NOT_FOUND");
    await limited("access", 10);
    const outingId = await outingIdForSlug(slug);
    const nonce = randomToken();
    await rpc("request_guest_access", { p_outing: outingId, p_participant: participantId, p_nonce_hash: sha256(nonce) });
    await setRequestCookie(outingId, nonce);
    return { ok: true };
  } catch (e) {
    return failure(e);
  }
}

/** Poll: has the organizer approved this device yet? */
export async function checkAccess(slug: string): Promise<ActionResult<{ status: string }>> {
  try {
    const outingId = await outingIdForSlug(slug);
    const nonce = await getRequestNonce(outingId);
    if (!nonce) return { ok: true, status: "none" };
    const t = newGuestToken();
    const res = await rpc<{ status: string }>("redeem_guest_access", {
      p_outing: outingId,
      p_nonce_hash: sha256(nonce),
      p_session_hash: t.hash,
      p_expires: t.expiresAt.toISOString(),
    });
    if (res.status === "redeemed") {
      await setGuestCookie(outingId, t.token);
      await clearRequestCookie(outingId);
    } else if (res.status === "denied" || res.status === "unknown" || res.status === "expired") {
      await clearRequestCookie(outingId);
    }
    return { ok: true, status: res.status };
  } catch (e) {
    return failure(e);
  }
}

// ---------------------------------------------------------------- claiming & sharing

async function guestContext(slug: string) {
  const outingId = await outingIdForSlug(slug);
  const participantId = await requireGuest(outingId);
  return { outingId, participantId };
}

export async function claim(slug: string, lineId: string, delta: number, key: string): Promise<ActionResult> {
  try {
    if (!uuid.safeParse(lineId).success || !idem.safeParse(key).success || ![1, -1].includes(delta)) {
      throw new FsError("INVALID_DELTA");
    }
    await limited("claim");
    const { outingId, participantId } = await guestContext(slug);
    await rpc("claim_units", { p_outing: outingId, p_participant: participantId, p_line: lineId, p_delta: delta, p_idem: key });
    return { ok: true };
  } catch (e) {
    return failure(e);
  }
}

const shareSchema = z.object({
  lineId: uuid,
  units: z.number().int().min(1).max(50),
  memberIds: z.array(uuid).min(1).max(30),
  key: idem,
  supersedesId: uuid.optional(),
});

export async function proposeShare(slug: string, input: z.input<typeof shareSchema>): Promise<ActionResult> {
  const parsed = shareSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Pick at least one other person to share with." };
  try {
    await limited("claim");
    const { outingId, participantId } = await guestContext(slug);
    const members = [...new Set([participantId, ...parsed.data.memberIds])];
    if (members.length < 2) return { ok: false, error: "Pick at least one other person to share with." };
    await rpc("create_share", {
      p_outing: outingId,
      p_initiator: participantId,
      p_line: parsed.data.lineId,
      p_units: parsed.data.units,
      p_members: members,
      p_idem: parsed.data.key,
      p_supersedes: parsed.data.supersedesId ?? null,
    });
    return { ok: true };
  } catch (e) {
    return failure(e);
  }
}

export async function answerShare(slug: string, allocationId: string, accept: boolean, key: string): Promise<ActionResult> {
  try {
    if (!uuid.safeParse(allocationId).success || !idem.safeParse(key).success) throw new FsError("NOT_FOUND");
    await limited("claim");
    const { outingId, participantId } = await guestContext(slug);
    await rpc("respond_share", {
      p_outing: outingId,
      p_participant: participantId,
      p_allocation: allocationId,
      p_accept: accept,
      p_idem: key,
    });
    return { ok: true };
  } catch (e) {
    return failure(e);
  }
}

export async function withdrawShare(slug: string, allocationId: string, key: string): Promise<ActionResult> {
  try {
    if (!uuid.safeParse(allocationId).success || !idem.safeParse(key).success) throw new FsError("NOT_FOUND");
    const { outingId, participantId } = await guestContext(slug);
    await rpc("cancel_share", { p_outing: outingId, p_participant: participantId, p_allocation: allocationId, p_idem: key });
    return { ok: true };
  } catch (e) {
    return failure(e);
  }
}

export async function answerAssignment(slug: string, allocationId: string, agree: boolean, key: string): Promise<ActionResult> {
  try {
    if (!uuid.safeParse(allocationId).success || !idem.safeParse(key).success) throw new FsError("NOT_FOUND");
    const { outingId, participantId } = await guestContext(slug);
    await rpc("acknowledge_assignment", {
      p_outing: outingId,
      p_participant: participantId,
      p_allocation: allocationId,
      p_agree: agree,
      p_idem: key,
    });
    return { ok: true };
  } catch (e) {
    return failure(e);
  }
}

export async function markDone(slug: string, done: boolean): Promise<ActionResult> {
  try {
    const { outingId, participantId } = await guestContext(slug);
    await rpc("set_guest_progress", { p_outing: outingId, p_participant: participantId, p_done: done });
    return { ok: true };
  } catch (e) {
    return failure(e);
  }
}
