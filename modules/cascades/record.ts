import type { AgentId } from "agents/record";
import { isFocusPlace } from "history";
import { InvalidJsonError, isRecord, isTime } from "lib/json";
import { parseItemVersion } from "storage";
import { type ItemVersion, revisionOf } from "workflow";

import type { Choice, Finding, NotedUnit, PointedPlace } from "./notes";

/** A thread of a module or of the product level, as cascades are kept by it. */
export interface ThreadPlace {
  scopeId: string;
  threadId: string;
}

/** The key of a thread among every module's. */
export const threadKey = ({ scopeId, threadId }: ThreadPlace): string => `${scopeId}/${threadId}`;

/** The thread a key names; the scope's id holds no slash. */
export function parseThreadKey(key: string): ThreadPlace {
  const slash = key.indexOf("/");
  return { scopeId: key.slice(0, slash), threadId: key.slice(slash + 1) };
}

/** Who made a change of a cascade: an agent, by its id, or the spec owner. */
export type ChangeAuthor = { kind: "agent"; agentId: AgentId } | { kind: "spec owner" };

/** One item change of a cascade: the item, its kind, and its version before the change, null for an item the change added, and after it. */
export interface MadeChange {
  itemId: string;
  kind: string;
  before: ItemVersion | null;
  after: ItemVersion;
}

/** One write of a cascade: who made it, when, the reply it came with, null for none, and the item changes it made. */
export interface CascadeWrite {
  by: ChangeAuthor;
  at: string;
  messageId: string | null;
  changes: MadeChange[];
}

/** A set of units an agent points the spec owner to, with the one text saying why they need the spec owner. */
export interface Pointer {
  places: PointedPlace[];
  text: string;
}

/** What a note says: a finding or a choice on one unit, or a pointer to a set of units. */
export type NoteBody = ({ kind: "finding" } & Finding) | ({ kind: "choice" } & Choice) | ({ kind: "pointer" } & Pointer);

/** How a note stopped being open, apart from its thread being resolved: withdrawn by the agent that gave it, with the reply it withdrew it in, or dismissed by the spec owner. */
export type NoteClosed = { how: "withdrawn"; at: string; messageId: string } | { how: "dismissed"; at: string };

/**
 * A finding, choice or pointer given in a thread: the id an agent names it
 * by to withdraw it, the agent that gave it and when, the reply it came
 * with or null for a pointer sent with a write and no reply, and whether it
 * is closed.
 */
export interface CascadeNote {
  id: string;
  agentId: AgentId;
  at: string;
  messageId: string | null;
  body: NoteBody;
  closed: NoteClosed | null;
}

/** A unit a Review answer checked: the unit, what a signature on it covered when the agent was given the review, and whether the agent's own changes for the thread touched it or the agent had taken part in it then. */
export interface CheckedUnit {
  unitId: string;
  covers: string;
  /** The agent's changes for the thread touched it, so the answer does not propose it. */
  touched?: true;
  /** The agent that reviewed it had taken part in it then. */
  ownWork?: true;
}

/** An agent's reply that is a Review answer: the reply, the agent, when, every unit it checked, and the findings and choices the agent gave before that it left open there, by id, which says they still hold. */
export interface ReviewAnswer {
  messageId: string;
  agentId: AgentId;
  at: string;
  checked: CheckedUnit[];
  left: string[];
}

/** How the spec owner decided an agent's request to park threads. */
export interface ParkDecision {
  how: "approved" | "declined";
  at: string;
}

/** An agent's request, made in a thread it has, that other threads be parked: the id it is decided by, the agent, when, the threads, and the spec owner's decision, null while it waits for one. */
export interface ParkRequest {
  id: string;
  agentId: AgentId;
  at: string;
  threads: ThreadPlace[];
  decided: ParkDecision | null;
}

/** A unit as it was at some moment: the unit, and what a signature on it covered then. */
export interface UnitThen {
  unitId: string;
  covers: string;
}

/** What a Review request gave an agent to check: the spec owner's message that asks for the review, and each unit it asks for, as it was when the request was last given to an agent. */
export interface ReviewAsked {
  messageId: string;
  units: UnitThen[];
}

/**
 * An agent's mark that its work for a cascade in one register is done:
 * nothing more to change there. It belongs to the cascade alone, for one
 * register of one module or of the product level: the agent that gave it,
 * when, the reply it gave it with, every unit the cascade held there then, as
 * it was, and every finding and choice given before that reply and open
 * there then, by id, which it answers. It stands while the thread holds that reply.
 */
export interface DoneMark {
  scopeId: string;
  register: string;
  by: Extract<ChangeAuthor, { kind: "agent" }>;
  at: string;
  messageId: string;
  units: UnitThen[];
  answers: string[];
}

/** The key of a register of a module or of the product level among every register of the project. */
export const registerAtKey = ({ scopeId, register }: Pick<DoneMark, "scopeId" | "register">): string => `${scopeId}/${register}`;

/** The key a done mark is kept by among a cascade's: its reply and its register, as a reply marks each register once. */
const doneMarkKey = (mark: DoneMark): string => `${mark.messageId}/${registerAtKey(mark)}`;

/** What Cascades keeps of one thread's cascade, apart from the project's history: its writes, its notes, what its Review requests gave agents to check, its Review answers, the requests to park made in it, and its done marks, oldest first. */
export interface CascadeRecord {
  writes: CascadeWrite[];
  notes: CascadeNote[];
  reviewsAsked: ReviewAsked[];
  reviewAnswers: ReviewAnswer[];
  parkRequests: ParkRequest[];
  doneMarks: DoneMark[];
}

export const EMPTY_CASCADE: CascadeRecord = { writes: [], notes: [], reviewsAsked: [], reviewAnswers: [], parkRequests: [], doneMarks: [] };

/** What Cascades keeps beside a project: each thread's cascade, by thread key. */
export type CascadesRecord = Readonly<Record<string, CascadeRecord>>;

export const EMPTY_RECORD: CascadesRecord = {};

/** What a record keeps of a thread's cascade; an empty one for a thread with none. */
export const cascadeIn = (record: CascadesRecord, place: ThreadPlace): CascadeRecord => record[threadKey(place)] ?? EMPTY_CASCADE;

const text = (value: unknown): value is string => typeof value === "string";
const textOrNull = (value: unknown): value is string | null => value === null || typeof value === "string";
const textOf = (value: unknown): string | null => (text(value) ? value : null);

/** What the project's own reader of a value, `parse`, makes of it; null for what that reader refuses. */
export function readAs<Value>(parse: (value: unknown, label: string) => Value, value: unknown): Value | null {
  try {
    return parse(value, "What a cascade keeps");
  } catch (error) {
    if (error instanceof InvalidJsonError) return null;
    throw error;
  }
}

/** An item version as a record or a thread keeps it; null for what is not one. */
export const versionOf = (value: unknown): ItemVersion | null => readAs(parseItemVersion, value);

function placeOf(value: unknown): ThreadPlace | null {
  return isRecord(value) && text(value.scopeId) && text(value.threadId) ? { scopeId: value.scopeId, threadId: value.threadId } : null;
}

function authorOf(value: unknown): ChangeAuthor | null {
  if (!isRecord(value)) return null;
  if (value.kind === "spec owner") return { kind: "spec owner" };
  return value.kind === "agent" && text(value.agentId) ? { kind: "agent", agentId: value.agentId } : null;
}

/** A cascade's versions as stored, by revision; what a stored change names by revision is taken from them. */
type StoredVersions = ReadonlyMap<string, ItemVersion>;

const NO_VERSIONS: StoredVersions = new Map();

/** A version a change holds whole, as an export holds it, or names by its revision among the cascade's stored versions; null for neither. */
function changedVersionOf(value: unknown, versions: StoredVersions): ItemVersion | null {
  return text(value) ? (versions.get(value) ?? null) : versionOf(value);
}

function madeChangeOf(value: unknown, versions: StoredVersions): MadeChange | null {
  if (!isRecord(value) || !text(value.itemId) || !text(value.kind)) return null;
  const after = changedVersionOf(value.after, versions);
  if (after == null) return null;
  const before = value.before === null ? null : changedVersionOf(value.before, versions);
  return before == null && value.before !== null ? null : { itemId: value.itemId, kind: value.kind, before, after };
}

function notedUnitOf(value: Record<string, unknown>): NotedUnit | null {
  if (!text(value.itemId) || !text(value.revision)) return null;
  const ownWork = value.ownWork === true ? { ownWork: true as const } : {};
  if (value.unit == null) return { itemId: value.itemId, revision: value.revision, ...ownWork };
  const unit = value.unit;
  if (!isRecord(unit) || (unit.kind !== "coverage" && unit.kind !== "impact") || !text(unit.stage)) return null;
  return { itemId: value.itemId, unit: { kind: unit.kind, stage: unit.stage }, revision: value.revision, ...ownWork };
}

function bodyOf(value: unknown): NoteBody | null {
  if (!isRecord(value)) return null;
  switch (value.kind) {
    case "finding": {
      const unit = notedUnitOf(value);
      return unit != null && text(value.rule) && text(value.how) ? { kind: "finding", ...unit, rule: value.rule, how: value.how } : null;
    }
    case "choice": {
      const unit = notedUnitOf(value);
      return unit != null && text(value.choice) ? { kind: "choice", ...unit, choice: value.choice } : null;
    }
    case "pointer": {
      const places = value.places;
      if (!Array.isArray(places) || places.length === 0 || !places.every((place) => isFocusPlace(place) && place.unitId != null) || !text(value.text)) return null;
      return { kind: "pointer", places: places as PointedPlace[], text: value.text };
    }
    default:
      return null;
  }
}

function closedOf(value: unknown): NoteClosed | null {
  if (!isRecord(value) || !isTime(value.at)) return null;
  if (value.how === "dismissed") return { how: "dismissed", at: value.at };
  return value.how === "withdrawn" && text(value.messageId) ? { how: "withdrawn", at: value.at, messageId: value.messageId } : null;
}

function noteOf(value: unknown): CascadeNote | null {
  if (!isRecord(value) || !text(value.id) || !text(value.agentId) || !isTime(value.at) || !textOrNull(value.messageId)) return null;
  const body = bodyOf(value.body);
  if (body == null) return null;
  const closed = value.closed === null ? null : closedOf(value.closed);
  if (closed == null && value.closed !== null) return null;
  return { id: value.id, agentId: value.agentId, at: value.at, messageId: value.messageId, body, closed };
}

function checkedOf(value: unknown): CheckedUnit | null {
  if (!isRecord(value) || !text(value.unitId) || !text(value.covers)) return null;
  return { unitId: value.unitId, covers: value.covers, ...(value.touched === true ? { touched: true as const } : {}), ...(value.ownWork === true ? { ownWork: true as const } : {}) };
}

const list = <Value>(entry: unknown, read: (item: unknown) => Value | null): Value[] => (Array.isArray(entry) ? entry.flatMap((item) => read(item) ?? []) : []);

function reviewAnswerOf(value: unknown): ReviewAnswer | null {
  if (!isRecord(value) || !text(value.messageId) || !text(value.agentId) || !isTime(value.at)) return null;
  return { messageId: value.messageId, agentId: value.agentId, at: value.at, checked: list(value.checked, checkedOf), left: list(value.left, textOf) };
}

function unitThenOf(value: unknown): UnitThen | null {
  return isRecord(value) && text(value.unitId) && text(value.covers) ? { unitId: value.unitId, covers: value.covers } : null;
}

function reviewAskedOf(value: unknown): ReviewAsked | null {
  return isRecord(value) && text(value.messageId) ? { messageId: value.messageId, units: list(value.units, unitThenOf) } : null;
}

function doneMarkOf(value: unknown): DoneMark | null {
  if (!isRecord(value) || !text(value.scopeId) || !text(value.register) || !isTime(value.at) || !text(value.messageId)) return null;
  const by = authorOf(value.by);
  return by?.kind !== "agent" ? null : { scopeId: value.scopeId, register: value.register, by, at: value.at, messageId: value.messageId, units: list(value.units, unitThenOf), answers: list(value.answers, textOf) };
}

function writeOf(value: unknown, versions: StoredVersions): CascadeWrite | null {
  if (!isRecord(value) || !isTime(value.at) || !textOrNull(value.messageId)) return null;
  const by = authorOf(value.by);
  return by == null ? null : { by, at: value.at, messageId: value.messageId, changes: list(value.changes, (change) => madeChangeOf(change, versions)) };
}

function parkRequestOf(value: unknown): ParkRequest | null {
  if (!isRecord(value) || !text(value.id) || !text(value.agentId) || !isTime(value.at)) return null;
  const decided = value.decided;
  if (decided !== null && (!isRecord(decided) || (decided.how !== "approved" && decided.how !== "declined") || !isTime(decided.at))) return null;
  return { id: value.id, agentId: value.agentId, at: value.at, threads: list(value.threads, placeOf), decided: decided == null ? null : { how: decided.how as ParkDecision["how"], at: decided.at as string } };
}

/** A thread's cascade as an export holds it, each version whole. */
function cascadeOf(value: unknown): CascadeRecord | null {
  if (!isRecord(value)) return null;
  return {
    writes: list(value.writes, (write) => writeOf(write, NO_VERSIONS)),
    notes: list(value.notes, noteOf),
    reviewsAsked: list(value.reviewsAsked, reviewAskedOf),
    reviewAnswers: list(value.reviewAnswers, reviewAnswerOf),
    parkRequests: list(value.parkRequests, parkRequestOf),
    doneMarks: list(value.doneMarks, doneMarkOf),
  };
}

/** What one entry of a stored record holds of a thread's cascade. */
type StoredKind = "write" | "version" | "note" | "reviewAsked" | "reviewAnswer" | "parkRequest" | "doneMark";

const STORED_KINDS: readonly StoredKind[] = ["write", "version", "note", "reviewAsked", "reviewAnswer", "parkRequest", "doneMark"];

/** The key of one entry of a stored record: the thread, what the entry holds, and its id among the thread's entries of that kind; a write's id is its place among the thread's writes. */
const storedKey = (key: string, kind: StoredKind, id: string | number): string => JSON.stringify([key, kind, id]);

function parseStoredKey(stored: string): { key: string; kind: StoredKind; id: string | number } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stored);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed) || parsed.length !== 3) return null;
  const [key, kind, id] = parsed as unknown[];
  if (!text(key) || !STORED_KINDS.includes(kind as StoredKind) || (!text(id) && typeof id !== "number")) return null;
  return { key, kind: kind as StoredKind, id };
}

/**
 * The stored value of each entry of a cascade, other than a version, read
 * from storage, or made for one, by the object a cascade holds: an
 * entry that did not change is the same stored value, which storage
 * recognises as unchanged and does not write again.
 */
const storedValues = new WeakMap<object, unknown>();

/** A write as storage keeps it: each version it changed named by its revision. */
function storedWrite(write: CascadeWrite, named: (version: ItemVersion) => string): unknown {
  const known = storedValues.get(write);
  if (known !== undefined) {
    for (const { before, after } of write.changes) {
      if (before != null) named(before);
      named(after);
    }
    return known;
  }
  const stored = { ...write, changes: write.changes.map((change) => ({ ...change, before: change.before == null ? null : named(change.before), after: named(change.after) })) };
  storedValues.set(write, stored);
  return stored;
}

/** The entries one cascade is stored as, made once for it. */
const storedEntries = new WeakMap<CascadeRecord, readonly (readonly [string, unknown])[]>();

/**
 * A thread's cascade as storage keeps it: an entry for each write, each
 * version its writes hold, once, by its revision, and everything else it
 * keeps, so that a change to the cascade writes only the entries it adds or
 * changes. A write names its versions by revision, since
 * a cascade holds the same version many times, as one change's after and the
 * next one's before. An export holds each version whole, in its write.
 */
function storedCascade(key: string, cascade: CascadeRecord): readonly (readonly [string, unknown])[] {
  const known = storedEntries.get(cascade);
  if (known !== undefined) return known;
  const versions = new Map<string, ItemVersion>();
  const named = (version: ItemVersion): string => {
    const revision = revisionOf(version);
    if (!versions.has(revision)) versions.set(revision, version);
    return revision;
  };
  const writes = cascade.writes.map((write, index) => [storedKey(key, "write", index), storedWrite(write, named)] as const);
  const entries = [
    ...writes,
    ...[...versions].map(([revision, version]) => [storedKey(key, "version", revision), version] as const),
    ...cascade.notes.map((note) => [storedKey(key, "note", note.id), storedValues.get(note) ?? note] as const),
    ...cascade.reviewsAsked.map((asked) => [storedKey(key, "reviewAsked", asked.messageId), storedValues.get(asked) ?? asked] as const),
    ...cascade.reviewAnswers.map((answer) => [storedKey(key, "reviewAnswer", answer.messageId), storedValues.get(answer) ?? answer] as const),
    ...cascade.parkRequests.map((request) => [storedKey(key, "parkRequest", request.id), storedValues.get(request) ?? request] as const),
    ...cascade.doneMarks.map((mark) => [storedKey(key, "doneMark", doneMarkKey(mark)), storedValues.get(mark) ?? mark] as const),
  ];
  storedEntries.set(cascade, entries);
  return entries;
}

/** What storage keeps of a record: an entry for each part of each thread's cascade, as `storedCascade` gives them. */
export function storedCascadesRecord(record: CascadesRecord): Readonly<Record<string, unknown>> {
  return Object.fromEntries(Object.entries(record).flatMap(([key, cascade]) => storedCascade(key, cascade)));
}

/** Read one stored entry, none when it cannot be read, keeping the stored value as the one to store for what it reads, so that it is not written again. */
function readStored<Value extends object>(raw: unknown, read: (value: unknown) => Value | null): Value[] {
  const value = read(raw);
  if (value == null) return [];
  storedValues.set(value, raw);
  return [value];
}

/** What a project's record keeps of Cascades, as storage holds it; what cannot be read is left out. */
export function parseStoredCascades(value: unknown): CascadesRecord {
  if (!isRecord(value)) return EMPTY_RECORD;
  type Read = { writes: [number, unknown][]; versions: Map<string, ItemVersion>; notes: CascadeNote[]; reviewsAsked: ReviewAsked[]; reviewAnswers: ReviewAnswer[]; parkRequests: ParkRequest[]; doneMarks: DoneMark[] };
  const threads = new Map<string, Read>();
  for (const [stored, raw] of Object.entries(value)) {
    const parsed = parseStoredKey(stored);
    if (parsed == null) continue;
    const thread: Read = threads.get(parsed.key) ?? { writes: [], versions: new Map(), notes: [], reviewsAsked: [], reviewAnswers: [], parkRequests: [], doneMarks: [] };
    threads.set(parsed.key, thread);
    switch (parsed.kind) {
      case "write":
        if (typeof parsed.id === "number") thread.writes.push([parsed.id, raw]);
        break;
      case "version": {
        const version = versionOf(raw);
        if (version != null && text(parsed.id)) thread.versions.set(parsed.id, version);
        break;
      }
      case "note":
        thread.notes.push(...readStored(raw, noteOf));
        break;
      case "reviewAsked":
        thread.reviewsAsked.push(...readStored(raw, reviewAskedOf));
        break;
      case "reviewAnswer":
        thread.reviewAnswers.push(...readStored(raw, reviewAnswerOf));
        break;
      case "parkRequest":
        thread.parkRequests.push(...readStored(raw, parkRequestOf));
        break;
      case "doneMark":
        thread.doneMarks.push(...readStored(raw, doneMarkOf));
        break;
    }
  }
  return Object.fromEntries([...threads].map(([key, { writes, versions, notes, reviewsAsked, reviewAnswers, parkRequests, doneMarks }]) => [
    key,
    {
      writes: writes.sort(([left], [right]) => left - right).flatMap(([, raw]) => readStored(raw, (each) => writeOf(each, versions))),
      notes,
      reviewsAsked,
      reviewAnswers,
      parkRequests,
      doneMarks,
    },
  ]));
}

/** What an export holds of Cascades: each thread's cascade, each version whole; what cannot be read is left out. */
export function parseCascadesRecord(value: unknown): CascadesRecord {
  if (!isRecord(value)) return EMPTY_RECORD;
  return Object.fromEntries(Object.entries(value).flatMap(([key, entry]) => {
    const parsed = cascadeOf(entry);
    return parsed == null ? [] : [[key, parsed]];
  }));
}

/** Whether a cascade keeps nothing. */
const keepsNothing = (cascade: CascadeRecord): boolean => Object.values(cascade).every((kept: readonly unknown[]) => kept.length === 0);

/** The cascade of each of `threads` that keeps anything, by thread key. */
function cascadesOfThreads(record: CascadesRecord, threads: readonly ThreadPlace[]): CascadesRecord {
  return Object.fromEntries(threads.flatMap((place): [string, CascadeRecord][] => {
    const key = threadKey(place);
    const cascade = record[key];
    return cascade == null || keepsNothing(cascade) ? [] : [[key, cascade]];
  }));
}

/**
 * What an export holds of a stored record: the cascade of each thread the
 * export holds that keeps anything, so that importing it brings each cascade
 * back with its thread, and nothing of a thread it leaves out.
 */
export function exportedCascades(stored: unknown, threads: readonly ThreadPlace[]): CascadesRecord {
  return cascadesOfThreads(parseStoredCascades(stored), threads);
}

/** What an import takes of the cascades an export holds: those of the threads the file holds, as `exportedCascades` gives them. */
export function importedCascades(exported: unknown, threads: readonly ThreadPlace[]): CascadesRecord {
  return cascadesOfThreads(parseCascadesRecord(exported), threads);
}

/** Each entry of two lists once, by `key`, an entry of `taken` in place of the same entry of `kept` where `wins` says so, in the order of `kept` and then of `taken`. */
function unionBy<Entry>(kept: readonly Entry[], taken: readonly Entry[], key: (entry: Entry) => string, wins: (taken: Entry, kept: Entry) => boolean): Entry[] {
  const merged = new Map<string, Entry>();
  for (const entry of kept) merged.set(key(entry), entry);
  for (const entry of taken) {
    const known = merged.get(key(entry));
    if (known == null || wins(entry, known)) merged.set(key(entry), entry);
  }
  return [...merged.values()];
}

/**
 * One thread's cascade as it is kept and as an export brought it: every write
 * of either, each once, oldest first, as a run of changes reads them; each
 * note, asked review, Review answer, request to park and done mark once, a
 * closed note in place of the same note open and a decided request in place
 * of the same request waiting.
 * The import of an export of the same project loses nothing made since the
 * export, which an undo of the import brings back with its threads.
 */
function mergedCascade(kept: CascadeRecord, taken: CascadeRecord): CascadeRecord {
  const writes = unionBy(kept.writes, taken.writes, (write) => JSON.stringify(write), () => false);
  return {
    // Stable, so writes made at the same time keep the order they were kept in.
    writes: writes.sort((left, right) => left.at.localeCompare(right.at)),
    notes: unionBy(kept.notes, taken.notes, ({ id }) => id, (note, known) => known.closed == null && note.closed != null),
    reviewsAsked: unionBy(kept.reviewsAsked, taken.reviewsAsked, ({ messageId }) => messageId, () => false),
    reviewAnswers: unionBy(kept.reviewAnswers, taken.reviewAnswers, ({ messageId }) => messageId, () => false),
    parkRequests: unionBy(kept.parkRequests, taken.parkRequests, ({ id }) => id, (request, known) => known.decided == null && request.decided != null),
    doneMarks: unionBy(kept.doneMarks, taken.doneMarks, doneMarkKey, () => false),
  };
}

/**
 * The record once an export is imported over a project: each cascade the
 * export holds merged with the cascade of the same thread, and every other
 * cascade as it was, since the record is never undone and an undo of the
 * import brings back the threads it replaced.
 */
export function withImportedCascades(kept: unknown, imported: unknown): CascadesRecord {
  const record = parseStoredCascades(kept);
  const taken = parseStoredCascades(imported);
  return { ...record, ...Object.fromEntries(Object.entries(taken).map(([key, cascade]) => [key, record[key] == null ? cascade : mergedCascade(record[key], cascade)])) };
}
