import { observable, runInAction } from "mobx";

import type { AgentId } from "agents/record";
import { UserFacingError } from "lib/errors";
import { type ProjectStore, scopeDisplayName } from "modules";
import { uuid } from "utilities";
import { type ItemVersion, parseUnitId, revisionOf, type Thread, versionIn } from "workflow";

import { type ChangedItem, changedItems, changedSince, isParked, openNotes, type ParkedChange, parkedChangesOf, type Proposed, proposedUnits, sameVersion, standingReviewAnswers } from "./cascade";
import { ProjectCascades } from "./holds";
import { notedUnitId, type NotedUnit, type ProposedUnit } from "./notes";
import {
  type CascadeNote,
  type CascadeRecord,
  cascadeIn,
  type CascadesRecord,
  type ChangeAuthor,
  type CheckedUnit,
  EMPTY_RECORD,
  type MadeChange,
  type NoteBody,
  type ParkRequest,
  parseCascadesRecord,
  type ThreadPlace,
  threadKey,
} from "./record";

/** Every item a project stores, by id, with its kind and version now, and the thread whose cascade holds each held item. */
export interface ProjectItems {
  items: Map<string, { kind: string; version: ItemVersion }>;
  holders: Map<string, ThreadPlace>;
}

/** Every item a project stores, by id, with its kind and version now. */
function itemsOf(project: ProjectStore): Map<string, { kind: string; version: ItemVersion }> {
  const items = new Map<string, { kind: string; version: ItemVersion }>();
  for (const store of project.allScopes) for (const [id, { item }] of store.storedIndex) items.set(id, { kind: item.kind, version: store.versionOf(id)! });
  return items;
}

/** A write as other cascades may refuse it: the items it changes or removes, the items it would put out of date, and the items the items it adds rest on, each of any module or the product level. */
export interface ReachingWrite {
  changes: readonly string[];
  outdates: readonly string[];
  addsOn: readonly string[];
}

/** Another cascade a write reaches into, and how: each item of its Hold the write would change, put out of date or build on. */
export interface ReachedHold {
  place: ThreadPlace;
  changes: string[];
  outdates: string[];
  addsOn: string[];
}

/** What an agent's reply gives a cascade besides its text: its findings, choices and pointer, the ids of the open notes it withdraws, and, for a Review answer, every unit it checked and those that were proposable for it. */
export interface GivenReply {
  notes: readonly NoteBody[];
  withdrawn: readonly string[];
  reviewAnswer: { checked: CheckedUnit[]; proposable: ProposedUnit[] } | null;
}

/** A parked change as an unpark reads it: the pair, the item's version now, null for none, and whether that is no longer its version before the change. */
export type ParkedChangeNow = ParkedChange & { now: ItemVersion | null; conflicting: boolean };

/**
 * What Cascades keeps beside a project, and every rule on cascades that
 * reads it: the writes, notes, Review answers and requests to park of each
 * thread, kept through `keep` apart from the project's history; and, for a
 * project store, what each cascade has changed and holds, derived from the
 * project and the record together.
 */
export class CascadesDesk {
  /** Observable, so that what each project store derives from it follows it. */
  private readonly box = observable.box<CascadesRecord>(EMPTY_RECORD, { deep: false });
  private readonly listeners = new Set<() => void>();
  private readonly derived = new WeakMap<ProjectStore, ProjectCascades>();

  constructor(
    /** The open project; null while none is open. */
    private readonly project: () => ProjectStore | null,
    /** Keep the record beside the open project. */
    private readonly keep: (record: CascadesRecord) => void,
  ) {}

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }

  get kept(): CascadesRecord {
    return this.box.get();
  }

  private save(record: CascadesRecord): void {
    runInAction(() => this.box.set(record));
    this.keep(record);
    this.changed();
  }

  /** A project opened, with what its record keeps. */
  load(value: unknown): void {
    runInAction(() => this.box.set(parseCascadesRecord(value)));
    this.changed();
  }

  /** The cascades of a project store, made once for it; it reads this desk's record. */
  readonly cascadesOf = (project: ProjectStore): ProjectCascades => {
    const known = this.derived.get(project);
    if (known != null) return known;
    const made = new ProjectCascades(project, () => this.box.get());
    this.derived.set(project, made);
    return made;
  };

  /** The open project's cascades; refused while no project is open. */
  live(): ProjectCascades {
    const project = this.project();
    if (project == null) throw new UserFacingError("No project is open.");
    return this.cascadesOf(project);
  }

  cascade(place: ThreadPlace): CascadeRecord {
    return cascadeIn(this.kept, place);
  }

  private saveCascade(place: ThreadPlace, cascade: CascadeRecord): void {
    this.save({ ...this.kept, [threadKey(place)]: cascade });
  }

  /** A thread of the open project, open or resolved; null for one it no longer holds. */
  threadAt(place: ThreadPlace): Thread | null {
    return this.live().storeWithId(place.scopeId)?.threads.find(({ id }) => id === place.threadId) ?? null;
  }

  /** A thread of the open project, as the spec owner and agents read it named: what it is on, after its module's name, such as "Requirements: thread on REQ-04". */
  threadLabel(place: ThreadPlace): string {
    const project = this.project();
    const store = project == null ? null : this.live().storeWithId(place.scopeId);
    const thread = store?.threads.find(({ id }) => id === place.threadId);
    if (project == null || store == null || thread == null) return "a thread no longer there";
    const scope = scopeDisplayName(project, place.scopeId);
    const on = thread.unitId == null ? store.registerLabel(thread.register) : thread.removedUnit != null ? `${thread.removedUnit.name} (removed)` : store.unitLabel(thread.unitId);
    return `${scope == null ? "" : `${scope}: `}thread on ${on}`;
  }

  // What a cascade's writes and replies record.

  /**
   * A write or a reply for a thread: the item changes it made, by whom,
   * and, from an agent, what its reply gives besides its text, each with
   * the reply it came with, null for none.
   */
  noteWork(place: ThreadPlace, by: ChangeAuthor, messageId: string | null, changes: readonly MadeChange[], reply: GivenReply | null = null): void {
    const given = by.kind === "agent" ? reply : null;
    if (changes.length === 0 && (given == null || (given.notes.length === 0 && given.withdrawn.length === 0 && given.reviewAnswer == null))) return;
    const at = new Date().toISOString();
    const cascade = this.cascade(place);
    const agentId = by.kind === "agent" ? by.agentId : null;
    this.saveCascade(place, {
      ...cascade,
      writes: changes.length === 0 ? cascade.writes : [...cascade.writes, { by, at, messageId, changes: [...changes] }],
      notes:
        given == null || agentId == null
          ? cascade.notes
          : [
              ...cascade.notes.map((note) => (note.closed == null && given.withdrawn.includes(note.id) ? { ...note, closed: { how: "withdrawn" as const, at } } : note)),
              ...given.notes.map((body) => ({ id: uuid(), agentId, at, messageId, body, closed: null })),
            ],
      reviewAnswers:
        given?.reviewAnswer == null || agentId == null || messageId == null ? cascade.reviewAnswers : [...cascade.reviewAnswers, { messageId, agentId, at, ...given.reviewAnswer }],
    });
  }

  /** The spec owner dismissed a note open in a thread. */
  dismiss(place: ThreadPlace, noteId: string): void {
    const thread = this.threadAt(place);
    const cascade = this.cascade(place);
    if (thread == null || !openNotes(thread, cascade).some(({ id }) => id === noteId)) throw new UserFacingError("That is no longer open in the thread.");
    const at = new Date().toISOString();
    this.saveCascade(place, { ...cascade, notes: cascade.notes.map((note) => (note.id === noteId ? { ...note, closed: { how: "dismissed", at } } : note)) });
  }

  /** An agent's request, made in a thread it has, that other threads be parked. Returns it. */
  requestParking(place: ThreadPlace, agentId: AgentId, threads: readonly ThreadPlace[]): ParkRequest {
    const request: ParkRequest = { id: uuid(), agentId, at: new Date().toISOString(), threads: [...threads], decided: null };
    const cascade = this.cascade(place);
    this.saveCascade(place, { ...cascade, parkRequests: [...cascade.parkRequests, request] });
    return request;
  }

  /** The spec owner decided a request to park; refused once it was decided. Returns it as decided. */
  decideParkRequest(place: ThreadPlace, requestId: string, how: "approved" | "declined"): ParkRequest {
    const cascade = this.cascade(place);
    const request = cascade.parkRequests.find(({ id }) => id === requestId);
    if (request == null || request.decided != null) throw new UserFacingError("That request to park was decided already.");
    const decided = { ...request, decided: { how, at: new Date().toISOString() } };
    this.saveCascade(place, { ...cascade, parkRequests: cascade.parkRequests.map((each) => (each.id === requestId ? decided : each)) });
    return decided;
  }

  // What the project and the record give together.

  /** What a noted unit is now, as its note records it: an item's revision, or what a signature on a coverage or an impact covers; null once it is gone. */
  readonly revisionNow = (noted: Pick<NotedUnit, "itemId" | "unit">): string | null => {
    const live = this.live();
    const store = live.storeOfItem(noted.itemId);
    if (store == null) return null;
    if (noted.unit == null) {
      const version = store.versionOf(noted.itemId);
      return version == null ? null : revisionOf(version);
    }
    return store.signingCovers(notedUnitId(noted));
  };

  /** Whether a unit a finding or a choice names changed since it was given, or is gone. */
  readonly changedSince = (noted: NotedUnit): boolean => changedSince(this.revisionNow, noted);

  /** What a signature on a unit of the open project would cover now; null for a unit no longer there. */
  readonly coversNow = (unitId: string): string | null => this.live().storeOfItem(parseUnitId(unitId).itemId)?.signingCovers(unitId) ?? null;

  /** The findings, choices and pointers open in a thread. */
  openNotes(place: ThreadPlace): CascadeNote[] {
    const thread = this.threadAt(place);
    return thread == null ? [] : openNotes(thread, this.cascade(place));
  }

  /** The items a thread's cascade has changed as the project is now, each with its version before the cascade's change. */
  changedOf(place: ThreadPlace): ChangedItem[] {
    const live = this.live();
    return live.open(place.threadId)?.changed ?? changedItems(this.cascade(place), (itemId) => live.versionOf(itemId));
  }

  /** The replies of a thread that are Review answers and still stand, by message id. */
  reviewAnswerIds(place: ThreadPlace): string[] {
    const thread = this.threadAt(place);
    return thread == null ? [] : standingReviewAnswers(thread, this.cascade(place)).map(({ messageId }) => messageId);
  }

  /** The units a thread proposes now, each with the Review answer that proposed it. */
  proposed(place: ThreadPlace): Proposed[] {
    const thread = this.threadAt(place);
    return thread == null ? [] : proposedUnits(this.coversNow, thread, this.cascade(place));
  }

  /**
   * The units a review asked in a thread is of: for a thread on a register,
   * the register's units; for a thread on a unit, the unit and every unit its
   * cascade holds in the thread's module or product level.
   */
  reviewedUnits(place: ThreadPlace): string[] {
    const live = this.live();
    const store = live.storeWithId(place.scopeId);
    const thread = this.threadAt(place);
    if (store == null || thread == null) return [];
    if (thread.unitId == null) return store.registerUnits(thread.register).map(({ unitId }) => unitId);
    const held = [...(live.holdOf(thread.id)?.units ?? [])].flatMap(([unitId, holder]) => (holder === store ? [unitId] : []));
    return [...new Set([...(store.unitState(thread.unitId) == null ? [] : [thread.unitId]), ...held])];
  }

  /** The units a review of what changed asks for in a thread: those of `reviewedUnits` added or changed since its latest Review answer, and those with a finding or a choice open in it; null before its first Review answer. */
  changedSinceReview(place: ThreadPlace): string[] | null {
    const thread = this.threadAt(place);
    if (thread == null) return null;
    const cascade = this.cascade(place);
    const latest = standingReviewAnswers(thread, cascade).at(-1);
    if (latest == null) return null;
    const seen = new Map(latest.checked.map(({ unitId, covers }) => [unitId, covers]));
    const changed = this.reviewedUnits(place).filter((unitId) => seen.get(unitId) !== this.coversNow(unitId));
    const noted = openNotes(thread, cascade).flatMap(({ body }) => (body.kind === "pointer" ? [] : [notedUnitId(body)]));
    return [...new Set([...changed, ...noted])];
  }

  /** Whether a thread is open and its cascade parked. */
  isParked(place: ThreadPlace): boolean {
    const thread = this.threadAt(place);
    return thread != null && isParked(thread);
  }

  /** A parked thread's parked changes, each with its item's version now and whether that is no longer the version before the change; refused for a thread that is not parked. */
  parkedChanges(place: ThreadPlace): ParkedChangeNow[] {
    const thread = this.threadAt(place);
    const parked = thread == null || thread.resolution != null ? null : parkedChangesOf(thread);
    if (parked == null) throw new UserFacingError("That thread is not parked.");
    const live = this.live();
    return parked.map((change) => {
      const now = live.versionOf(change.itemId);
      return { ...change, now, conflicting: !sameVersion(now, change.before) };
    });
  }

  /** The items that link to any of these items, of every module and the product level, which a change of them puts out of date. */
  linkingTo(itemIds: readonly string[]): string[] {
    const project = this.project();
    if (project == null) return [];
    return [...new Set(itemIds.flatMap((itemId) => project.allScopes.flatMap((store) => store.linkingItems().get(itemId) ?? [])))];
  }

  /** Every other open cascade's Hold a write for a thread, `place`, or for none, would reach into, with how. */
  reachedHolds(place: ThreadPlace | null, write: ReachingWrite): ReachedHold[] {
    const reached = new Map<string, ReachedHold>();
    const live = this.live();
    const note = (itemIds: readonly string[], how: "changes" | "outdates" | "addsOn") => {
      for (const itemId of new Set(itemIds)) {
        const hold = live.holdOfUnit(itemId);
        if (hold == null || (place != null && hold.cascade.key === threadKey(place))) continue;
        const entry = reached.get(hold.cascade.key) ?? { place: hold.cascade.place, changes: [], outdates: [], addsOn: [] };
        entry[how].push(itemId);
        reached.set(hold.cascade.key, entry);
      }
    };
    note(write.changes, "changes");
    note(write.outdates, "outdates");
    note(write.addsOn, "addsOn");
    return [...reached.values()];
  }

  /** Why an open thread cannot be resolved now: its cascade, not parked, holds units not signed yet; null when it can be. */
  resolveProblem(place: ThreadPlace): string | null {
    const live = this.live();
    const hold = live.holdOf(place.threadId);
    if (hold == null) return null;
    // Named from the thread's module or product level, so a unit of another one carries its name.
    const unsigned = [...hold.units].flatMap(([unitId, store]) => {
      const state = store.unitState(unitId);
      if (state == null) return [];
      const signed = state.kind === "item" ? state.signsAs == null : state.signatureCounts;
      return signed ? [] : [hold.cascade.store.unitLabel(unitId)];
    });
    if (unsigned.length === 0) return null;
    const named = unsigned.length > 5 ? `${unsigned.slice(0, 5).join(", ")} and ${unsigned.length - 5} more` : unsigned.join(", ");
    return `The thread still holds what is not signed: ${named}. Sign it first, or park the thread and then resolve it, which drops its unsigned changes.`;
  }

  /** Every item the open project stores now, by id, with its kind and version, as an action is about to change them; and the thread whose cascade holds each held item. */
  snapshot(): ProjectItems {
    const live = this.live();
    const holders = new Map<string, ThreadPlace>();
    for (const hold of live.holds()) for (const itemId of hold.items) holders.set(itemId, hold.cascade.place);
    return { items: itemsOf(live.project), holders };
  }

  /**
   * The spec owner's action changed items: each change to an item a
   * cascade held before it, or holds once it is made, such as an item added
   * on a held item, joins that cascade.
   */
  joinSpecOwnerChanges(before: ProjectItems): void {
    const live = this.live();
    const now = itemsOf(live.project);
    const joined = new Map<string, { place: ThreadPlace; changes: MadeChange[] }>();
    for (const itemId of new Set([...before.items.keys(), ...now.keys()])) {
      const was = before.items.get(itemId) ?? null;
      const is = now.get(itemId) ?? null;
      if (sameVersion(was?.version ?? null, is?.version ?? null)) continue;
      const place = before.holders.get(itemId) ?? live.holdOfUnit(itemId)?.cascade.place ?? null;
      if (place == null) continue;
      // An item gone with its change, such as one never signed that was removed, is removed as of the version it had.
      const after = is?.version ?? versionIn(was!.version.scope, { ...was!.version, removed: true });
      const entry = joined.get(threadKey(place)) ?? { place, changes: [] };
      entry.changes.push({ itemId, kind: (is ?? was)!.kind, before: was?.version ?? null, after });
      joined.set(threadKey(place), entry);
    }
    for (const { place, changes } of joined.values()) this.noteWork(place, { kind: "spec owner" }, null, changes);
  }

  /** Each thread with a cascade the record keeps, as kept. */
  entries(): [string, CascadeRecord][] {
    return Object.entries(this.kept);
  }
}
