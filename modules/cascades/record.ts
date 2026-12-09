import type { AgentId } from "agents/record";
import { isFocusPlace } from "history";
import { isRecord } from "lib/json";
import type { ItemVersion } from "workflow";

import type { Choice, Finding, NotedUnit, PointedPlace, ProposedUnit } from "./notes";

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

/** A unit a Review answer checked: the unit and what a signature on it covered then. */
export interface CheckedUnit {
  unitId: string;
  covers: string;
}

/** An agent's reply that is a Review answer: the reply, the agent, when, every unit it checked, and those of them that were proposable for it. */
export interface ReviewAnswer {
  messageId: string;
  agentId: AgentId;
  at: string;
  checked: CheckedUnit[];
  proposable: ProposedUnit[];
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

/** What Cascades keeps of one thread's cascade, apart from the project's history: its writes, its notes, its Review answers and the requests to park made in it, oldest first. */
export interface CascadeRecord {
  writes: CascadeWrite[];
  notes: CascadeNote[];
  reviewAnswers: ReviewAnswer[];
  parkRequests: ParkRequest[];
}

export const EMPTY_CASCADE: CascadeRecord = { writes: [], notes: [], reviewAnswers: [], parkRequests: [] };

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

function madeChangeOf(value: unknown): MadeChange | null {
  if (!isRecord(value) || !text(value.itemId) || !text(value.kind)) return null;
  const after = versionOf(value.after);
  return after == null ? null : { itemId: value.itemId, kind: value.kind, before: versionOf(value.before), after };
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
  return isRecord(value) && text(value.unitId) && text(value.covers) ? { unitId: value.unitId, covers: value.covers } : null;
}

function proposableOf(value: unknown): ProposedUnit | null {
  const checked = checkedOf(value);
  return checked == null || !isRecord(value) ? null : { ...checked, ...(value.ownWork === true ? { ownWork: true as const } : {}) };
}

const list = <Value>(entry: unknown, read: (item: unknown) => Value | null): Value[] => (Array.isArray(entry) ? entry.flatMap((item) => read(item) ?? []) : []);

function reviewAnswerOf(value: unknown): ReviewAnswer | null {
  if (!isRecord(value) || !text(value.messageId) || !text(value.agentId) || !text(value.at)) return null;
  return { messageId: value.messageId, agentId: value.agentId, at: value.at, checked: list(value.checked, checkedOf), proposable: list(value.proposable, proposableOf) };
}

function writeOf(value: unknown): CascadeWrite | null {
  if (!isRecord(value) || !text(value.at) || !textOrNull(value.messageId)) return null;
  const by = authorOf(value.by);
  return by == null ? null : { by, at: value.at, messageId: value.messageId, changes: list(value.changes, madeChangeOf) };
}

function parkRequestOf(value: unknown): ParkRequest | null {
  if (!isRecord(value) || !text(value.id) || !text(value.agentId) || !text(value.at)) return null;
  const decided = value.decided;
  if (decided !== null && (!isRecord(decided) || (decided.how !== "approved" && decided.how !== "declined") || !text(decided.at))) return null;
  return { id: value.id, agentId: value.agentId, at: value.at, threads: list(value.threads, placeOf), decided: decided == null ? null : { how: decided.how as ParkDecision["how"], at: decided.at as string } };
}

function cascadeOf(value: unknown): CascadeRecord | null {
  if (!isRecord(value)) return null;
  return { writes: list(value.writes, writeOf), notes: list(value.notes, noteOf), reviewAnswers: list(value.reviewAnswers, reviewAnswerOf), parkRequests: list(value.parkRequests, parkRequestOf) };
}

/** What a project's record keeps of Cascades; what cannot be read is left out. */
export function parseCascadesRecord(value: unknown): CascadesRecord {
  if (!isRecord(value)) return EMPTY_RECORD;
  return Object.fromEntries(Object.entries(value).flatMap(([key, entry]) => {
    const parsed = cascadeOf(entry);
    return parsed == null ? [] : [[key, parsed]];
  }));
}
