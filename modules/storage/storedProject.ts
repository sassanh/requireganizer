import { UserFacingError } from "lib/errors";
import type { ProjectIdentity } from "lib/projectStorage";

import type { Address } from "./address";
import type { ProjectRecord, RecordedWrites } from "./record";

/** The stored project as read: missing, unreadable with the reason, or a state with its address and the identity stored with it. */
export type StoredProject =
  | { kind: "missing" }
  | { kind: "unreadable"; problem: string }
  | { kind: "readable"; address: Address; identity: ProjectIdentity };

/** Why a stored project whose data holds no valid project cannot be opened, from what reading the data threw. */
export function invalidProjectProblem(name: string, error: unknown): string {
  return `${name} cannot be opened because its stored data is invalid: ${error instanceof Error ? error.message : String(error)}`;
}

/**
 * How the stored project differs from the one Requireganizer last wrote,
 * because something else changed or removed it, such as a checkout of the
 * project file. `problem` says why the changed project cannot be opened;
 * null when it can. Then `contentChanged` says whether its state changed,
 * and `newName` is the name it has now, null when that did not change; with
 * neither, only its id changed.
 */
export type OutsideChange =
  | { kind: "changed"; problem: string }
  | { kind: "changed"; problem: null; contentChanged: boolean; newName: string | null }
  | { kind: "removed" };

function sameIdentity(left: ProjectIdentity, right: ProjectIdentity): boolean {
  return left.id === right.id && left.name === right.name;
}

/** The writes a record names, the newest first: the one under way, then the last one done. */
function writesOf(record: RecordedWrites): { address: Address; identity: ProjectIdentity | null }[] {
  return [
    { address: record.writing, identity: record.writingIdentity },
    { address: record.lastWritten, identity: record.lastWrittenIdentity },
  ].flatMap(({ address, identity }) => (address == null ? [] : [{ address, identity }]));
}

/** The identity the newest write a record names gave the project; null when none is known. */
export function writtenIdentityOf(record: RecordedWrites | null): ProjectIdentity | null {
  return (record == null ? undefined : writesOf(record)[0])?.identity ?? null;
}

/**
 * The one rule for whether the stored project changed outside
 * Requireganizer. It is unchanged while its state and its identity are both
 * those last written or both those being written, however its bytes are laid
 * out; where the identity written is not known, the state alone says. One
 * that cannot be read is a change, with the reason; a missing one is a
 * removal once Requireganizer wrote it. Without a record there is nothing it
 * could have changed from.
 */
export function storedProjectChange(stored: StoredProject, record: RecordedWrites | null): OutsideChange | null {
  if (record == null) return null;
  switch (stored.kind) {
    case "missing":
      return record.lastWritten == null ? null : { kind: "removed" };
    case "unreadable":
      return { kind: "changed", problem: stored.problem };
    case "readable": {
      const { address, identity } = stored;
      const writes = writesOf(record);
      const ofState = writes.filter((write) => write.address === address);
      if (ofState.some((write) => write.identity == null || sameIdentity(write.identity, identity))) return null;
      const writtenName = (ofState[0] ?? writes[0])?.identity?.name ?? identity.name;
      return { kind: "changed", problem: null, contentChanged: ofState.length === 0, newName: identity.name === writtenName ? null : identity.name };
    }
  }
}

/**
 * Why a write may not replace the stored project; null when it may. One
 * changed or removed outside Requireganizer is replaced only when the spec
 * owner chose it, or when it already is the project written, which loses
 * nothing. `storage` is how messages name the storage.
 */
export function refusalToReplace(
  stored: StoredProject,
  record: RecordedWrites | null,
  write: { project: ProjectIdentity; address: Address; overOutsideChange: boolean },
  storage: string,
): UserFacingError | null {
  const holdsWritten = stored.kind === "readable" && stored.address === write.address && sameIdentity(stored.identity, write.project);
  if (write.overOutsideChange || holdsWritten || storedProjectChange(stored, record) == null) return null;
  return new UserFacingError(
    `The project in ${storage} changed outside Requireganizer, so it was not overwritten. Choose in Requireganizer which project to keep.`,
  );
}

/**
 * What opening a project shows and writes, from the stored project S, the
 * state last written W and the state the project was at C, which the
 * project's history keeps.
 * - `open stored`: S is W or the one being written, and is C.
 * - `write current`: S is W or the one being written but not C, so
 *   Requireganizer's own change was not written, as after a crash. C shows
 *   and is written.
 * - `outside change`: S changed or was removed outside Requireganizer. C
 *   shows, and nothing is written until the spec owner chooses.
 * - `start`: there is no record or no C, so S becomes W, with no steps.
 * - `cannot open`: there is no C to show instead of a stored project that
 *   cannot be opened.
 * The project opens under the name stored with it. Where C shows in place of
 * S, `name` is the one it opens under: S's, but with an outside change the
 * one Requireganizer last wrote, so a changed name shows only once the spec
 * owner opens the changed project; null when neither is known.
 */
export type Opening<Readable> =
  | { kind: "open stored"; stored: Readable }
  | { kind: "write current"; current: Address; name: string | null }
  | { kind: "outside change"; change: OutsideChange; current: Address; name: string | null }
  | { kind: "start"; stored: Readable }
  | { kind: "cannot open"; problem: string | null };

type ReadableOf<Stored extends StoredProject> = Extract<Stored, { kind: "readable" }>;

function isReadable<Stored extends StoredProject>(stored: Stored): stored is ReadableOf<Stored> {
  return stored.kind === "readable";
}

export function openingOf<Stored extends StoredProject>(
  stored: Stored,
  record: ProjectRecord | null,
  current: Address | null,
): Opening<ReadableOf<Stored>> {
  if (record == null || current == null) {
    if (isReadable(stored)) return { kind: "start", stored };
    return { kind: "cannot open", problem: stored.kind === "unreadable" ? stored.problem : null };
  }
  const change = storedProjectChange(stored, record);
  const storedName = isReadable(stored) ? stored.identity.name : null;
  const writtenName = writtenIdentityOf(record)?.name ?? null;
  if (change != null) return { kind: "outside change", change, current, name: writtenName ?? storedName };
  return isReadable(stored) && stored.address === current
    ? { kind: "open stored", stored }
    : { kind: "write current", current, name: storedName ?? writtenName };
}
