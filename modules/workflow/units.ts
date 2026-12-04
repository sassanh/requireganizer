/** A unit's address: an item by its id, a coverage or an impact by the stage that asks for it and the item it is on. */
export type UnitAddress =
  | { kind: "item"; itemId: string }
  | { kind: "coverage"; stage: string; itemId: string }
  | { kind: "impact"; stage: string; itemId: string };

export function coverageUnitId(stage: string, itemId: string): string {
  return `coverage:${stage}:${itemId}`;
}

export function impactUnitId(stage: string, itemId: string): string {
  return `impact:${stage}:${itemId}`;
}

/**
 * Where a thread shows in its register: on its unit, or, for a thread on
 * the register itself, in a place of its own among the register's threads,
 * which names no unit.
 */
export function threadPlace(thread: { id: string; unitId: string | null }): string {
  return thread.unitId ?? `register-thread:${thread.id}`;
}

export function parseUnitId(unitId: string): UnitAddress {
  const [kind, stage, itemId, ...rest] = unitId.split(":");
  if ((kind === "coverage" || kind === "impact") && stage != null && itemId != null && rest.length === 0) {
    return { kind, stage, itemId };
  }
  return { kind: "item", itemId: unitId };
}

/**
 * Where signing a unit moves the focus: from `from`, among the units its
 * register showed before the signature, in `shownBefore`, to the next one,
 * wrapping around, that is not approved, or with `toSignable` that is
 * signable. The page sends it with the signature, so the step records the
 * move with the change.
 */
export interface SignatureFocusMove {
  from: string;
  shownBefore: string[];
  toSignable: boolean;
}

/**
 * The unit now in the place of one that is gone: of the units its register
 * showed around it, in `shownBefore`, the next that still exists, else the
 * nearest before it that does; null for the register itself, when none does or
 * the unit was not shown there.
 */
export function unitInPlaceOf(unitId: string, shownBefore: readonly string[], exists: (unitId: string) => boolean): string | null {
  const index = shownBefore.indexOf(unitId);
  if (index === -1) return null;
  return (
    shownBefore.slice(index + 1).find(exists) ??
    shownBefore.slice(0, index).reverse().find(exists) ??
    null
  );
}

/** Why a unit is not approved, each reason the spec owner is shown. */
export enum NotApprovedReason {
  NoSignature = "no-signature",
  OpenThread = "open-thread",
  OutOfDate = "out-of-date",
}

export const NOT_APPROVED_REASON_LABELS: Record<NotApprovedReason, string> = {
  [NotApprovedReason.NoSignature]: "No counting signature",
  [NotApprovedReason.OpenThread]: "Open thread",
  [NotApprovedReason.OutOfDate]: "Out of date",
};

/** Why an item an out-of-date item references or depends on makes it out of date. */
export enum LinkReason {
  Changed = "changed",
  Removed = "removed",
  NotApproved = "not-approved",
  OutOfDate = "out-of-date",
}

/** How an item that no longer exists is named, wherever it was named. */
export const REMOVED_ITEM = "a removed item";

export const LINK_REASON_LABELS: Record<LinkReason, string> = {
  [LinkReason.Changed]: "changed",
  [LinkReason.Removed]: "removed",
  [LinkReason.NotApproved]: "not approved",
  [LinkReason.OutOfDate]: "out of date itself",
};

/** What a signable item would be signed as, each item counted once. */
export enum SignableCategory {
  New = "new",
  Changed = "changed",
  OutOfDate = "out-of-date",
}

export const SIGNABLE_CATEGORY_LABELS: Record<SignableCategory, string> = {
  [SignableCategory.New]: "new",
  [SignableCategory.Changed]: "changed",
  [SignableCategory.OutOfDate]: "out of date",
};

/** A register's progress: whether it holds items, and whether everything in it is approved. */
export type RegisterProgress = "empty" | "in-progress" | "complete";

export const REGISTER_PROGRESS_LABELS: Record<RegisterProgress, string> = {
  empty: "Empty",
  "in-progress": "In progress",
  complete: "Complete",
};
