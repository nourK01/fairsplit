/** A business-rule refusal raised by a database function as FS_<CODE>. */
export class FsError extends Error {
  constructor(
    public readonly code: string,
    public readonly detail: Record<string, unknown> = {},
  ) {
    super(`FS_${code}`);
  }
}

/** Plain-language messages for the organizer and guests. */
export function friendlyMessage(code: string, detail: Record<string, unknown> = {}): string {
  switch (code) {
    case "UNAUTHORIZED":
      return "Your organizer session has ended. Please unlock the outing again.";
    case "NOT_FOUND":
      return "We couldn't find that. It may have been removed.";
    case "WRONG_STATUS":
      return "This outing has already been shared, so this step can't be changed here.";
    case "NO_BIRTHDAY_GUEST":
      return "Add at least one birthday guest.";
    case "DUPLICATE_NAME":
      return `There are two people called "${String(detail.name ?? "")}". Add a nickname to tell them apart.`;
    case "INVALID_CAKE":
      return "The cake price doesn't look right.";
    case "RECEIPT_CONFIRMED":
      return "The receipt is locked. Tap “Edit receipt” to change it.";
    case "RECEIPT_EMPTY":
      return "Add at least one item from the receipt.";
    case "PRINTED_TOTAL_REQUIRED":
      return "Enter the total printed at the bottom of the receipt.";
    case "RECEIPT_MISMATCH":
      return "The items and charges don't add up to the printed total yet.";
    case "RECEIPT_NOT_CONFIRMED":
      return "Confirm the receipt before sharing.";
    case "RATE_REQUIRED":
      return "Enter and confirm the USD ↔ LBP exchange rate first.";
    case "INVALID_RATE":
      return "Enter the rate as LBP per 1 USD, e.g. 89000.";
    case "INVALID_TIP":
      return "The tip must be between 0% and 100%.";
    case "RATE_LIMITED":
      return "Too many attempts from this device. Please wait a bit and try again.";
    case "LOCKED":
      return "Too many wrong PINs. This outing is locked for a while.";
    case "BAD_PIN":
      return "That PIN is not correct.";
    case "BAD_LINK":
      return "This organizer link isn't valid. Use the full link you saved when sharing the outing.";
    case "BAD_RECOVERY_CODE":
      return "That recovery code is not correct.";
    // ---- guests
    case "NOT_JOINED":
      return "You're not signed in to this outing on this phone. Open the link and tap your name.";
    case "ALREADY_JOINED":
      return "Someone is already using this name. If it's you on a new phone, ask the organizer to let you back in.";
    case "OUTING_FULL":
      return "This outing already has everyone expected. Ask the organizer to add you.";
    case "NOT_PARTICIPANT":
      return "You're not on this outing's list.";
    case "SOLD_OUT":
      return Number(detail.available) > 0
        ? `Only ${String(detail.available)} left. Someone just claimed the rest.`
        : "Someone just took the last one.";
    case "NEGATIVE_UNITS":
      return "You haven't claimed that one.";
    case "INVALID_DELTA":
    case "INVALID_UNITS":
      return "That number doesn't look right.";
    case "OUTING_NOT_OPEN":
      return "The organizer has locked the bill, so items can't be changed now.";
    case "CAKE_LINE":
      return "The cake is shared by everyone automatically.";
    case "INVALID_MEMBERS":
    case "INITIATOR_NOT_MEMBER":
      return "Pick at least one other person to share with.";
    case "NOT_PENDING":
      return "This request was already answered or cancelled.";
    case "ALREADY_RESPONDED":
      return "You've already answered this.";
    case "NOT_MEMBER":
      return "This request isn't for you.";
    case "NOT_INITIATOR":
      return "Only the person who sent this request can cancel it.";
    case "CHANGE_ALREADY_PROPOSED":
      return "A change to this shared item is already waiting for answers.";
    case "BAD_SUPERSEDE":
      return "This shared item can't be changed that way.";
    // ---- organizer
    case "OPEN_SHARES":
      return "Some shared items are still waiting for answers.";
    case "DISPUTES":
      return "Someone said an item you assigned isn't theirs.";
    case "UNCLAIMED":
      return "Some items haven't been claimed yet.";
    case "STALE":
      return "Something changed while you were reviewing. Check the new totals and try again.";
    case "NOT_RECONCILED":
      return "The totals don't add up exactly. Nothing was saved.";
    case "HAS_ITEMS":
      return "This person has items. Remove or reassign them first.";
    case "REASON_REQUIRED":
      return "Add a short reason.";
    case "INVALID_AMOUNT":
      return "Enter an amount greater than zero.";
    case "ALREADY_CLOSED":
      return "This was already handled.";
    default:
      return "Something went wrong. Please try again.";
  }
}

export type ActionResult<T extends object = object> =
  | ({ ok: true } & T)
  | { ok: false; error: string; code?: string; detail?: Record<string, unknown> };

export function failure(e: unknown): { ok: false; error: string; code?: string; detail?: Record<string, unknown> } {
  if (e instanceof FsError) {
    return { ok: false, error: friendlyMessage(e.code, e.detail), code: e.code, detail: e.detail };
  }
  // Next.js redirects/notFound are thrown errors that must propagate.
  if (e && typeof e === "object" && "digest" in e && String((e as { digest: unknown }).digest).startsWith("NEXT_")) {
    throw e;
  }
  console.error(e);
  return { ok: false, error: friendlyMessage("") };
}
