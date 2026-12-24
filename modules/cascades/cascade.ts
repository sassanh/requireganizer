import { unitText, type UnitText } from "lib/errors";
import { isRecord } from "lib/json";
import { type ItemHistory, type ItemVersion, type KeptVersion, revisionOf, type SignatureMark, type Thread } from "workflow";

import { notedUnitId, type NotedUnit, type ProposedUnit } from "./notes";
import { type CascadeNote, type CascadeRecord, type CheckedUnit, type ReviewAnswer, versionOf } from "./record";

/** The key Cascades keeps its annotation of a thread under, in the project's history with the thread. */
const OWN = "cascades";

/** One unsigned change of a parked cascade, kept as a pair: the item, its kind, its version before the change, null for an item the change added, and its version after it. */
export interface ParkedChange {
  itemId: string;
  kind: string;
  before: ItemVersion | null;
  after: ItemVersion;
  /** For an item the change added, which parking takes out, its history then: when it was added and the versions it had, which unparking brings back with it. */
  history?: ItemHistory;
}

const timeOrNull = (value: unknown): value is string | null => value === null || typeof value === "string";

function signatureMarkOf(value: unknown): SignatureMark | null {
  if (!isRecord(value) || !isRecord(value.signer) || !timeOrNull(value.at)) return null;
  return value as unknown as SignatureMark;
}

function keptVersionOf(value: unknown): KeptVersion | null {
  if (!isRecord(value) || versionOf(value.version) == null || !timeOrNull(value.at) || !Array.isArray(value.signatures)) return null;
  return value.signatures.every((mark) => signatureMarkOf(mark) != null) ? (value as unknown as KeptVersion) : null;
}

/** An item's history as a parked change keeps it; null for none or one not of that shape. */
function itemHistoryOf(value: unknown): ItemHistory | null {
  if (!isRecord(value) || !timeOrNull(value.addedAt) || !Array.isArray(value.versions)) return null;
  return value.versions.every((kept) => keptVersionOf(kept) != null) ? (value as unknown as ItemHistory) : null;
}

function parkedChangeOf(value: unknown): ParkedChange | null {
  if (!isRecord(value) || typeof value.itemId !== "string" || typeof value.kind !== "string") return null;
  const after = versionOf(value.after);
  if (after == null) return null;
  const history = itemHistoryOf(value.history);
  return { itemId: value.itemId, kind: value.kind, before: versionOf(value.before), after, ...(history == null ? {} : { history }) };
}

/** A thread's parked changes, as its annotation keeps them; null for a thread whose cascade is not parked. A parked thread that was resolved keeps them, as the changes it dropped. */
export function parkedChangesOf(thread: Pick<Thread, "annotations">): ParkedChange[] | null {
  const own = thread.annotations?.[OWN];
  if (!isRecord(own) || !Array.isArray(own.parked)) return null;
  return own.parked.flatMap((change) => parkedChangeOf(change) ?? []);
}

/** The change an open thread's parked cascade keeps that would bring an item back into its scope, with that thread; null for none. */
export function parkedReturnOf<T extends Pick<Thread, "annotations" | "resolution">>(threads: readonly T[], itemId: string): { thread: T; change: ParkedChange } | null {
  for (const thread of threads) {
    if (!isParked(thread)) continue;
    const change = parkedChangesOf(thread)?.find((parked) => parked.itemId === itemId && !parked.after.removed);
    if (change != null) return { thread, change };
  }
  return null;
}

/** The annotation a thread is parked with, its parked changes kept in it; null, for no annotation, unparks it. */
export function parkedAnnotation(changes: readonly ParkedChange[] | null): { key: string; value: unknown } {
  return { key: OWN, value: changes == null ? null : { parked: changes } };
}

/** Whether a thread's cascade is parked now: it is open and parked. */
export function isParked(thread: Pick<Thread, "annotations" | "resolution">): boolean {
  return thread.resolution == null && parkedChangesOf(thread) != null;
}

/** Whether a resolved thread was resolved while its cascade was parked, which dropped its parked changes. */
export function resolvedWhileParked(thread: Pick<Thread, "annotations" | "resolution">): boolean {
  return thread.resolution != null && parkedChangesOf(thread) != null;
}

/** Each version's revision, worked out once. */
const revisions = new WeakMap<ItemVersion, string>();

function revisionOfVersion(version: ItemVersion): string {
  const known = revisions.get(version);
  if (known != null) return known;
  const revision = revisionOf(version);
  revisions.set(version, revision);
  return revision;
}

/** Whether two versions of an item are the same, null standing for no version. */
export function sameVersion(left: ItemVersion | null, right: ItemVersion | null): boolean {
  if (left == null || right == null) return left === right;
  return left === right || revisionOfVersion(left) === revisionOfVersion(right);
}

/** An item a cascade changed: the item, its kind, its version before the cascade's change, null for an item the cascade added, and each version its changes reached up to its version now. */
export interface ChangedItem {
  itemId: string;
  kind: string;
  before: ItemVersion | null;
  reached: readonly ItemVersion[];
}

/**
 * The items a cascade has changed as the project is now: each item whose
 * current version is one its changes reached, and not the version before
 * them. A change starts a run of changes to its item, and each later change
 * from where the run reached goes on with it; any other change starts a new
 * run. An undo, a redo or another thread's change that takes an item away
 * from what the cascade's changes made of it takes the item out of the
 * cascade's changes, with no record of it, and bringing that back brings it
 * back. An item gone once its removal was signed matches the removal.
 */
export function changedItems(cascade: Pick<CascadeRecord, "writes">, current: (itemId: string) => ItemVersion | null): ChangedItem[] {
  const runs = new Map<string, { kind: string; runs: { start: ItemVersion | null; reached: ItemVersion[] }[] }>();
  for (const write of cascade.writes) {
    for (const change of write.changes) {
      const entry = runs.get(change.itemId) ?? { kind: change.kind, runs: [] };
      const run = entry.runs.at(-1);
      if (run != null && sameVersion(change.before, run.reached.at(-1)!)) run.reached.push(change.after);
      else entry.runs.push({ start: change.before, reached: [change.after] });
      runs.set(change.itemId, entry);
    }
  }
  return [...runs].flatMap(([itemId, { kind, runs: itemRuns }]): ChangedItem[] => {
    const now = current(itemId);
    const reaches = (version: ItemVersion) => (now == null ? version.removed : sameVersion(now, version));
    const run = itemRuns.findLast(({ reached }) => reached.some(reaches));
    if (run == null || sameVersion(now, run.start) || (now == null && run.start == null)) return [];
    // What the run reached after the version now, such as what an undo took back, is none of the cascade's.
    return [{ itemId, kind, before: run.start, reached: run.reached.slice(0, run.reached.findLastIndex(reaches) + 1) }];
  });
}

/** Whether what came with a reply still stands: it came with no reply, or with one the thread still holds, as an undo can take a reply back. */
export function stands(thread: Pick<Thread, "messages">, messageId: string | null): boolean {
  return messageId == null || thread.messages.some(({ id }) => id === messageId);
}

/** Whether a note is closed: dismissed, or withdrawn with a reply that still stands, as an undo that takes the reply back takes the withdrawal back. */
function isClosed(thread: Pick<Thread, "messages">, { closed }: Pick<CascadeNote, "closed">): boolean {
  return closed != null && (closed.how === "dismissed" || stands(thread, closed.messageId));
}

/** The notes open in a thread: given in it, still standing, neither withdrawn nor dismissed, while the thread is not resolved. */
export function openNotes(thread: Pick<Thread, "messages" | "resolution">, cascade: Pick<CascadeRecord, "notes">): CascadeNote[] {
  if (thread.resolution != null) return [];
  return cascade.notes.filter((note) => !isClosed(thread, note) && stands(thread, note.messageId));
}

/** The Review answers of a thread that still stand, in the order the thread holds them. */
export function standingReviewAnswers(thread: Pick<Thread, "messages">, cascade: Pick<CascadeRecord, "reviewAnswers">): ReviewAnswer[] {
  const place = new Map(thread.messages.map(({ id }, index) => [id, index]));
  return cascade.reviewAnswers.filter(({ messageId }) => place.has(messageId)).sort((left, right) => place.get(left.messageId)! - place.get(right.messageId)!);
}

/** Each unit the Review answers of a thread checked, by id, as the latest of them that checked it did, with that answer. */
export function latestChecks(thread: Pick<Thread, "messages">, cascade: Pick<CascadeRecord, "reviewAnswers">): Map<string, CheckedUnit & { answer: ReviewAnswer }> {
  return new Map(standingReviewAnswers(thread, cascade).flatMap((answer) => answer.checked.map((unit) => [unit.unitId, { ...unit, answer }] as const)));
}

/** A unit a thread proposes, with the Review answer that checked it. */
export type Proposed = ProposedUnit & { answer: ReviewAnswer };

/**
 * The units a thread could propose: each unit checked by the latest Review
 * answer that checked it, unchanged since, that the answering agent's own
 * changes for the thread did not touch, with no finding or choice open in the
 * thread. `covers` gives what a signature on a unit would cover now. They
 * come in the order of the Review answers, each answer's units in the order
 * it checked them. What the thread proposes of them is those one act can
 * sign, as things are or once the others it proposes are signed.
 */
export function proposalCandidates(covers: (unitId: string) => string | null, thread: Pick<Thread, "messages" | "resolution">, cascade: Pick<CascadeRecord, "reviewAnswers" | "notes">): Proposed[] {
  const latest = latestChecks(thread, cascade);
  const noted = new Set(openNotes(thread, cascade).flatMap(({ body }) => (body.kind === "pointer" ? [] : [notedUnitId(body)])));
  return standingReviewAnswers(thread, cascade).flatMap((answer) =>
    answer.checked.flatMap(({ unitId, covers: checked, touched, ownWork }): Proposed[] =>
      latest.get(unitId)?.answer !== answer || touched === true || noted.has(unitId) || covers(unitId) !== checked ? [] : [{ unitId, covers: checked, ...(ownWork === true ? { ownWork } : {}), answer }],
    ),
  );
}

/** Whether a unit a finding or a choice names changed since, or is gone, which marks the note for rechecking; `now` gives what the unit is now, as the note records it. */
export function changedSince(now: (noted: Pick<NotedUnit, "itemId" | "unit">) => string | null, noted: NotedUnit): boolean {
  return now(noted) !== noted.revision;
}

/** Why a frozen thread takes no message and is assigned to no agent, naming the thread whose cascade holds what it is on. */
export function frozenText(holder: string | UnitText): UnitText {
  return unitText`The thread is frozen while “${holder}” holds what it is on: it takes no message and is assigned to no agent until that cascade no longer holds it.`;
}

/** Why no thread opens on a unit a cascade holds, naming the thread whose cascade holds it. */
export function heldUnitText(holder: string | UnitText): UnitText {
  return unitText`No thread opens on what a cascade holds: “${holder}” holds it, so send your message in that thread.`;
}
