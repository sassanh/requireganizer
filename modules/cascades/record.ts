import type { AgentId } from "agents/record";
import { isFocusPlace } from "history";
import { isRecord } from "lib/json";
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

/** How a note stopped being open, apart from its thread being resolved: withdrawn by the agent that had the thread, or dismissed by the spec owner. */
export interface NoteClosed {
  how: "withdrawn" | "dismissed";
  at: string;
}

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

/** A unit a Review answer checked: the unit, what a signature on it covered then, and whether the agent's own changes for the thread touched it or the agent had taken part in it then. */
export interface CheckedUnit {
  unitId: string;
  covers: string;
  /** The agent's changes for the thread touched it, so the answer does not propose it. */
  touched?: true;
  /** The agent that reviewed it had taken part in it then. */
  ownWork?: true;
}

/** An agent's reply that is a Review answer: the reply, the agent, when, and every unit it checked. */
export interface ReviewAnswer {
  messageId: string;
  agentId: AgentId;
  at: string;
  checked: CheckedUnit[];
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

/** A unit a done mark records: the unit, and what a signature on it covered when the mark was given. */
export interface MarkedUnit {
  unitId: string;
  covers: string;
}

/**
 * The mark that the work of a cascade in one register is done: nothing
 * more to change there. It belongs to the cascade alone, for one register of
 * one module or of the product level: who gave it, when, the reply an agent
 * gave it with, null for the spec owner's, and every unit the cascade held
 * there then, as it was. It counts while each unit the cascade holds there is
 * one of them, as it was.
 */
export interface DoneMark {
  scopeId: string;
  register: string;
  by: ChangeAuthor;
  at: string;
  messageId: string | null;
  units: MarkedUnit[];
}

/** The key a done mark is kept by among a cascade's: its module or product level and its register. */
export const doneMarkKey = ({ scopeId, register }: Pick<DoneMark, "scopeId" | "register">): string => `${scopeId}/${register}`;

/** What Cascades keeps of one thread's cascade, apart from the project's history: its writes, its notes, its Review answers, the requests to park made in it, oldest first, and its done marks, one for each register at most. */
export interface CascadeRecord {
  writes: CascadeWrite[];
  notes: CascadeNote[];
  reviewAnswers: ReviewAnswer[];
  parkRequests: ParkRequest[];
  doneMarks: DoneMark[];
}

export const EMPTY_CASCADE: CascadeRecord = { writes: [], notes: [], reviewAnswers: [], parkRequests: [], doneMarks: [] };

/** What Cascades keeps beside a project: each thread's cascade, by thread key. */
export type CascadesRecord = Readonly<Record<string, CascadeRecord>>;

export const EMPTY_RECORD: CascadesRecord = {};

/** What a record keeps of a thread's cascade; an empty one for a thread with none. */
export const cascadeIn = (record: CascadesRecord, place: ThreadPlace): CascadeRecord => record[threadKey(place)] ?? EMPTY_CASCADE;

const text = (value: unknown): value is string => typeof value === "string";
const textOrNull = (value: unknown): value is string | null => value === null || typeof value === "string";

/** An item version as a record or a thread keeps it; null for what is not one. */
export function versionOf(value: unknown): ItemVersion | null {
  if (!isRecord(value) || !textOrNull(value.scope) || !isRecord(value.content) || !Array.isArray(value.references) || !Array.isArray(value.dependencies) || typeof value.removed !== "boolean") return null;
  return value as unknown as ItemVersion;
}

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

function noteOf(value: unknown): CascadeNote | null {
  if (!isRecord(value) || !text(value.id) || !text(value.agentId) || !text(value.at) || !textOrNull(value.messageId)) return null;
  const body = bodyOf(value.body);
  if (body == null) return null;
  const closed = value.closed;
  if (closed !== null && (!isRecord(closed) || (closed.how !== "withdrawn" && closed.how !== "dismissed") || !text(closed.at))) return null;
  return { id: value.id, agentId: value.agentId, at: value.at, messageId: value.messageId, body, closed: closed == null ? null : { how: closed.how as NoteClosed["how"], at: closed.at as string } };
}

function checkedOf(value: unknown): CheckedUnit | null {
  if (!isRecord(value) || !text(value.unitId) || !text(value.covers)) return null;
  return { unitId: value.unitId, covers: value.covers, ...(value.touched === true ? { touched: true as const } : {}), ...(value.ownWork === true ? { ownWork: true as const } : {}) };
}

const list = <Value>(entry: unknown, read: (item: unknown) => Value | null): Value[] => (Array.isArray(entry) ? entry.flatMap((item) => read(item) ?? []) : []);

function reviewAnswerOf(value: unknown): ReviewAnswer | null {
  if (!isRecord(value) || !text(value.messageId) || !text(value.agentId) || !text(value.at)) return null;
  return { messageId: value.messageId, agentId: value.agentId, at: value.at, checked: list(value.checked, checkedOf) };
}

function markedUnitOf(value: unknown): MarkedUnit | null {
  return isRecord(value) && text(value.unitId) && text(value.covers) ? { unitId: value.unitId, covers: value.covers } : null;
}

function doneMarkOf(value: unknown): DoneMark | null {
  if (!isRecord(value) || !text(value.scopeId) || !text(value.register) || !text(value.at) || !textOrNull(value.messageId)) return null;
  const by = authorOf(value.by);
  return by == null ? null : { scopeId: value.scopeId, register: value.register, by, at: value.at, messageId: value.messageId, units: list(value.units, markedUnitOf) };
}

function writeOf(value: unknown, versions: StoredVersions): CascadeWrite | null {
  if (!isRecord(value) || !text(value.at) || !textOrNull(value.messageId)) return null;
  const by = authorOf(value.by);
  return by == null ? null : { by, at: value.at, messageId: value.messageId, changes: list(value.changes, (change) => madeChangeOf(change, versions)) };
}

function parkRequestOf(value: unknown): ParkRequest | null {
  if (!isRecord(value) || !text(value.id) || !text(value.agentId) || !text(value.at)) return null;
  const decided = value.decided;
  if (decided !== null && (!isRecord(decided) || (decided.how !== "approved" && decided.how !== "declined") || !text(decided.at))) return null;
  return { id: value.id, agentId: value.agentId, at: value.at, threads: list(value.threads, placeOf), decided: decided == null ? null : { how: decided.how as ParkDecision["how"], at: decided.at as string } };
}

/** A thread's cascade as an export holds it, each version whole. */
function cascadeOf(value: unknown): CascadeRecord | null {
  if (!isRecord(value)) return null;
  return {
    writes: list(value.writes, (write) => writeOf(write, NO_VERSIONS)),
    notes: list(value.notes, noteOf),
    reviewAnswers: list(value.reviewAnswers, reviewAnswerOf),
    parkRequests: list(value.parkRequests, parkRequestOf),
    doneMarks: list(value.doneMarks, doneMarkOf),
  };
}

/** What one entry of a stored record holds of a thread's cascade. */
type StoredKind = "write" | "version" | "note" | "reviewAnswer" | "parkRequest" | "doneMark";

const STORED_KINDS: readonly StoredKind[] = ["write", "version", "note", "reviewAnswer", "parkRequest", "doneMark"];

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
 * The stored value of each write, note, Review answer and request to park
 * read from storage, or made for one, by the object a cascade holds: an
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
 * version its writes hold, once, by its revision, each note, Review answer
 * and request to park, so that a change to the cascade writes only the
 * entries it adds or changes. A write names its versions by revision, since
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
  type Read = { writes: [number, unknown][]; versions: Map<string, ItemVersion>; notes: CascadeNote[]; reviewAnswers: ReviewAnswer[]; parkRequests: ParkRequest[]; doneMarks: DoneMark[] };
  const threads = new Map<string, Read>();
  for (const [stored, raw] of Object.entries(value)) {
    const parsed = parseStoredKey(stored);
    if (parsed == null) continue;
    const thread: Read = threads.get(parsed.key) ?? { writes: [], versions: new Map(), notes: [], reviewAnswers: [], parkRequests: [], doneMarks: [] };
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
  return Object.fromEntries([...threads].map(([key, { writes, versions, notes, reviewAnswers, parkRequests, doneMarks }]) => [
    key,
    {
      writes: writes.sort(([left], [right]) => left - right).flatMap(([, raw]) => readStored(raw, (each) => writeOf(each, versions))),
      notes,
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

/** Whether a cascade keeps nothing: no write, note, Review answer, request to park or done mark. */
const keepsNothing = ({ writes, notes, reviewAnswers, parkRequests, doneMarks }: CascadeRecord): boolean =>
  writes.length === 0 && notes.length === 0 && reviewAnswers.length === 0 && parkRequests.length === 0 && doneMarks.length === 0;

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
 * note, Review answer and request to park once, a closed note in place of the
 * same note open and a decided request in place of the same request waiting;
 * and, for each register, the later of the two done marks.
 * The import of an export of the same project loses nothing made since the
 * export, which an undo of the import brings back with its threads.
 */
function mergedCascade(kept: CascadeRecord, taken: CascadeRecord): CascadeRecord {
  const writes = unionBy(kept.writes, taken.writes, (write) => JSON.stringify(write), () => false);
  return {
    // Stable, so writes made at the same time keep the order they were kept in.
    writes: writes.sort((left, right) => left.at.localeCompare(right.at)),
    notes: unionBy(kept.notes, taken.notes, ({ id }) => id, (note, known) => known.closed == null && note.closed != null),
    reviewAnswers: unionBy(kept.reviewAnswers, taken.reviewAnswers, ({ messageId }) => messageId, () => false),
    parkRequests: unionBy(kept.parkRequests, taken.parkRequests, ({ id }) => id, (request, known) => known.decided == null && request.decided != null),
    doneMarks: unionBy(kept.doneMarks, taken.doneMarks, doneMarkKey, (mark, known) => mark.at > known.at),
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
