"use server";

import {
  generateRecoveryCode,
  hashSecret,
  normalizeRecoveryCode,
  pinProblem,
  sameHash,
  sha256,
  verifySecret,
} from "../crypto";
import { db, rpc } from "../db";
import { type ActionResult, FsError, failure } from "../errors";
import { clientIp, createOrganizerSession, isUuid } from "../session";

interface Credential {
  pinHash: string | null;
  recoveryHash: string | null;
  lockedUntil: string | null;
  adminKeyHash: string;
}

async function loadCredential(outingId: string): Promise<Credential> {
  if (!isUuid(outingId)) throw new FsError("BAD_LINK");
  const { data } = await db()
    .from("outing")
    .select("admin_key_hash, organizer_credential(pin_hash, recovery_code_hash, locked_until)")
    .eq("id", outingId)
    .maybeSingle();
  if (!data) throw new FsError("BAD_LINK");
  const row = data as unknown as {
    admin_key_hash: string;
    organizer_credential:
      | { pin_hash: string | null; recovery_code_hash: string | null; locked_until: string | null }
      | null;
  };
  return {
    adminKeyHash: row.admin_key_hash,
    pinHash: row.organizer_credential?.pin_hash ?? null,
    recoveryHash: row.organizer_credential?.recovery_code_hash ?? null,
    lockedUntil: row.organizer_credential?.locked_until ?? null,
  };
}

async function guard(outingId: string, adminKey: string, bucket: string): Promise<Credential> {
  const allowed = await rpc<boolean>("hit_rate_limit", {
    p_key: `${bucket}:${await clientIp()}`,
    p_limit: 20,
    p_window_seconds: 3600,
  });
  if (!allowed) throw new FsError("RATE_LIMITED");
  const cred = await loadCredential(outingId);
  // The organizer link's key must match before any PIN is even checked.
  if (!adminKey || !sameHash(sha256(adminKey), cred.adminKeyHash)) throw new FsError("BAD_LINK");
  if (!cred.pinHash) throw new FsError("BAD_LINK"); // not published yet
  if (cred.lockedUntil && new Date(cred.lockedUntil) > new Date()) {
    throw new FsError("LOCKED", { until: cred.lockedUntil });
  }
  return cred;
}

/** Unlock an outing on this device with the organizer link + PIN. */
export async function organizerLogin(
  outingId: string,
  adminKey: string,
  pin: string,
): Promise<ActionResult<{ attemptsLeft?: number }>> {
  try {
    const cred = await guard(outingId, adminKey, "login");
    const ok = await verifySecret(pin, cred.pinHash);
    const res = await rpc<{ locked_until: string | null; attempts_left: number }>("record_pin_attempt", {
      p_outing: outingId,
      p_success: ok,
    });
    if (!ok) {
      if (res.locked_until) throw new FsError("LOCKED", { until: res.locked_until });
      return { ok: false, error: `That PIN is not correct. ${res.attempts_left} tries left before a pause.`, code: "BAD_PIN" };
    }
    await createOrganizerSession(outingId);
    return { ok: true };
  } catch (e) {
    return failure(e);
  }
}

/** Forgot the PIN: organizer link + recovery code → new PIN and a new recovery code. */
export async function recoverOrganizerPin(
  outingId: string,
  adminKey: string,
  recoveryCode: string,
  newPin: string,
  newPinAgain: string,
): Promise<ActionResult<{ recoveryCode: string }>> {
  const problem = pinProblem(newPin);
  if (problem) return { ok: false, error: problem };
  if (newPin !== newPinAgain) return { ok: false, error: "The two PINs don't match." };
  try {
    const cred = await guard(outingId, adminKey, "recover");
    const ok = await verifySecret(normalizeRecoveryCode(recoveryCode), cred.recoveryHash);
    if (!ok) {
      // Wrong recovery codes count toward the same lockout as wrong PINs.
      const res = await rpc<{ locked_until: string | null }>("record_pin_attempt", {
        p_outing: outingId,
        p_success: false,
      });
      if (res.locked_until) throw new FsError("LOCKED", { until: res.locked_until });
      throw new FsError("BAD_RECOVERY_CODE");
    }
    const fresh = generateRecoveryCode();
    const [pinHash, recoveryHash] = await Promise.all([
      hashSecret(newPin),
      hashSecret(normalizeRecoveryCode(fresh)),
    ]);
    // Signs out every organizer device, then sign this one in.
    await rpc("set_organizer_pin", { p_outing: outingId, p_pin_hash: pinHash, p_recovery_hash: recoveryHash });
    await createOrganizerSession(outingId);
    return { ok: true, recoveryCode: fresh };
  } catch (e) {
    return failure(e);
  }
}
