import { observable, runInAction } from "mobx";

import type { AgentId } from "agents/record";
import { joinedUnitText, unitText, type UnitText, UserFacingError } from "lib/errors";
import { type ProjectStore, scopeDisplayName } from "modules";
import type { Store } from "store";
import { newId } from "utilities";
import { type ItemVersion, parseUnitId, revisionOf, signableInOneAct, type Thread, unitRestsOn, versionIn } from "workflow";

import { type ChangedItem, changedItems, changedSince, isParked, openNotes, type ParkedChange, parkedChangesOf, type Proposed, proposalCandidates, sameVersion, standingReviewAnswers, stands } from "./cascade";
import { cascadeFront, type FrontRegister, unsettled } from "./front";
import { type Hold, type Overlap, ProjectCascades, unitSigned } from "./holds";
import { notedUnitId, type NotedUnit } from "./notes";
import {
  type CascadeNote,
  type CascadeRecord,
  cascadeIn,
  type CascadesRecord,
  type ChangeAuthor,
  type CheckedUnit,
  type DoneMark,
  doneMarkKey,
  EMPTY_RECORD,
  type MadeChange,
  type NoteBody,
  type ParkRequest,
  parseStoredCascades,
  storedCascadesRecord,
  type ThreadPlace,
  threadKey,
} from "./record";

/** Every item a project stores, by id, with its kind and version now, and the thread whose cascade holds each held item. */
export interface ProjectItems {
  items: Map<string, { kind: string; version: ItemVersion }>;
  holders: Map<string, ThreadPlace>;
  /** The threads whose cascades hold a coverage or an impact that rests on an item, or that the item left without a signature that counts, by the item's id. */
  coveringHolders: Map<string, ThreadPlace[]>;
  /** The open cascades whose Holds, each worked out on its own, overlap, as only a change made outside Requireganizer leaves them. */
  overlaps: ReadonlyMap<string, Overlap>;
  /** What each open cascade held. */
  holds: readonly Hold[];
}

/** The threads whose cascades hold a coverage or an impact, as the project is now, by the id of each item it rests on, a coverage on the item it covers and each referencing it, and of each item that left it without a signature that counts, such as one that no longer references the item it covers. */
function coveringHoldersOf(live: ProjectCascades): Map<string, ThreadPlace[]> {
  const holders = new Map<string, ThreadPlace[]>();
  for (const hold of live.holds()) {
    for (const [unitId, store] of hold.units) {
      if (parseUnitId(unitId).kind === "item") continue;
      for (const itemId of new Set([...unitRestsOn(store, unitId), ...live.leftUnsignedThrough(store, unitId)])) holders.set(itemId, [...(holders.get(itemId) ?? []), hold.cascade.place]);
    }
  }
  return holders;
}

/** Every item a project stores, by id, with its kind and version now. */
function itemsOf(project: ProjectStore): Map<string, { kind: string; version: ItemVersion }> {
  const items = new Map<string, { kind: string; version: ItemVersion }>();
  for (const store of project.allScopes) for (const [id, { item }] of store.storedIndex) items.set(id, { kind: item.kind, version: store.versionOf(id)! });
  return items;
}

/** A register of a module or of the product level, by the module's or the product level's id. */
export interface RegisterAt {
  scopeId: string;
  register: string;
}

/** What an agent's reply gives a cascade besides its text: its findings, choices and pointer, the ids of the open notes it withdraws, for a Review answer every unit it checked, and the registers it marks done. */
export interface GivenReply {
  notes: readonly NoteBody[];
  withdrawn: readonly string[];
  reviewAnswer: { checked: CheckedUnit[] } | null;
  done?: readonly RegisterAt[];
}

/**
 * Where the work of a cascade stands in a register at its front: to write,
 * while no done mark of the cascade counts there or a finding or a choice is
 * open in its thread on a unit there; to review, once a done mark counts and
 * nothing is open there, while some unsettled unit there is not checked, as
 * it is now, by the latest Review answer of the thread that checked it; to
 * sign, once every one is.
 */
export type FrontState = "to write" | "to review" | "to sign";

/** A register at a cascade's front, with the units of the cascade there that are unsettled and rest only on what is signed, where its work stands there, and whether a done mark of the cascade counts there. */
export type FrontWork = Omit<FrontRegister, "unsettled"> & { state: FrontState; done: boolean };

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
    /** Keep the record beside the open project, as storage keeps it. */
    private readonly keep: (stored: unknown) => void,
  ) {}

  /** The record as this desk last kept it or loaded it, as storage holds it. */
  private storedValue: unknown = null;

  /** Whether a value kept beside the project is the record this desk last kept or loaded. */
  holds(stored: unknown): boolean {
    return stored === this.storedValue;
  }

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
    this.storedValue = storedCascadesRecord(record);
    this.keep(this.storedValue);
    this.changed();
  }

  /** A project opened, with what its record keeps. */
  load(value: unknown): void {
    runInAction(() => this.box.set(parseStoredCascades(value)));
    this.storedValue = value;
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
    return String(this.namedThreadLabel(place));
  }

  /** A thread named as `threadLabel` names it, with the unit it is on as the page shows it, as its chip. */
  namedThreadLabel(place: ThreadPlace): UnitText {
    const project = this.project();
    const store = project == null ? null : this.live().storeWithId(place.scopeId);
    const thread = store?.threads.find(({ id }) => id === place.threadId);
    if (project == null || store == null || thread == null) return unitText`a thread no longer there`;
    const scope = scopeDisplayName(project, place.scopeId);
    const on =
      thread.unitId == null
        ? store.registerLabel(thread.register)
        : thread.removedUnit != null
          ? `${thread.removedUnit.name} (removed)`
          : { ...store.namedUnit(thread.unitId), scopeId: place.scopeId };
    return unitText`${scope == null ? "" : `${scope}: `}thread on ${on}`;
  }

  // What a cascade's writes and replies record.

  /**
   * A write or a reply for a thread: the item changes it made, by whom,
   * and, from an agent, what its reply gives besides its text, each with
   * the reply it came with, null for none.
   */
  noteWork(place: ThreadPlace, by: ChangeAuthor, messageId: string | null, changes: readonly MadeChange[], reply: GivenReply | null = null): void {
    const given = by.kind === "agent" ? reply : null;
    const done = given?.done ?? [];
    if (changes.length === 0 && done.length === 0 && (given == null || (given.notes.length === 0 && given.withdrawn.length === 0 && given.reviewAnswer == null))) return;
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
              ...given.notes.map((body) => ({ id: newId(), agentId, at, messageId, body, closed: null })),
            ],
      reviewAnswers:
        given?.reviewAnswer == null || agentId == null || messageId == null ? cascade.reviewAnswers : [...cascade.reviewAnswers, { messageId, agentId, at, ...given.reviewAnswer }],
    });
    // Marked once the changes count, so that each mark records the units its register holds with them.
    if (done.length > 0) this.saveMarks(place, done.map((at) => this.markOf(place, at, by, messageId)));
  }

  // Done marks.

  /** Every unit a thread's cascade holds in a register now, with what a signature on it would cover. */
  private heldIn(place: ThreadPlace, at: RegisterAt): { unitId: string; covers: string }[] {
    const live = this.live();
    const hold = live.holdOf(place.threadId);
    if (hold == null) return [];
    return [...hold.units].flatMap(([unitId, store]) => {
      if (live.project.idOf(store) !== at.scopeId || store.unitState(unitId)?.register !== at.register) return [];
      const covers = store.signingCovers(unitId);
      return covers == null ? [] : [{ unitId, covers }];
    });
  }

  /** A done mark of a thread's cascade for a register, as it holds it now. */
  private markOf(place: ThreadPlace, at: RegisterAt, by: ChangeAuthor, messageId: string | null): DoneMark {
    return { scopeId: at.scopeId, register: at.register, by, at: new Date().toISOString(), messageId, units: this.heldIn(place, at) };
  }

  /** Keep done marks in a thread's cascade, each in place of the one for its register. */
  private saveMarks(place: ThreadPlace, marks: readonly DoneMark[]): void {
    const cascade = this.cascade(place);
    const replaced = new Set(marks.map(doneMarkKey));
    this.saveCascade(place, { ...cascade, doneMarks: [...cascade.doneMarks.filter((mark) => !replaced.has(doneMarkKey(mark))), ...marks] });
  }

  /** The spec owner marked the work of a thread's cascade in a register done, or cleared its mark; refused for a register where the open cascade holds nothing unsettled. */
  markDone(place: ThreadPlace, at: RegisterAt, done: boolean): void {
    if (!done) {
      const cascade = this.cascade(place);
      this.saveCascade(place, { ...cascade, doneMarks: cascade.doneMarks.filter((mark) => doneMarkKey(mark) !== doneMarkKey(at)) });
      return;
    }
    if (!this.unsettledIn(place).has(doneMarkKey(at))) throw new UserFacingError("The thread's cascade holds nothing there to mark done.");
    this.saveMarks(place, [this.markOf(place, at, { kind: "spec owner" }, null)]);
  }

  /** The registers, by `doneMarkKey`, where a thread's open cascade holds an unsettled unit. */
  private unsettledIn(place: ThreadPlace): Set<string> {
    const live = this.live();
    const keys = new Set<string>();
    for (const [unitId, store] of live.holdOf(place.threadId)?.units ?? []) {
      const register = store.unitState(unitId)?.register;
      if (register != null && unsettled(store, unitId)) keys.add(doneMarkKey({ scopeId: live.project.idOf(store), register }));
    }
    return keys;
  }

  /** The front of a thread's open cascade, as `cascadeFront` reads it from what it holds; none for a cascade that holds nothing, such as a parked one. */
  front(place: ThreadPlace): FrontRegister[] {
    const live = this.live();
    const hold = live.holdOf(place.threadId);
    if (hold == null) return [];
    const held = [...hold.units].flatMap(([unitId, store]) => {
      const register = store.unitState(unitId)?.register;
      return register == null ? [] : [{ unitId, scopeId: live.project.idOf(store), store, register }];
    });
    return cascadeFront(held, (itemId) => live.storeOfItem(itemId), (scopeId, register) => live.closedToWrites(scopeId, place.threadId, register) == null, live.project.allScopes.map((store) => live.project.idOf(store)));
  }

  /** Whether a done mark counts: it still stands, as an undo can take back the reply that gave it, and each unit the cascade holds in its register is one it records, as it recorded it. */
  private markCounts(thread: Thread, mark: DoneMark, held: readonly { unitId: string; covers: string }[]): boolean {
    if (!stands(thread, mark.messageId)) return false;
    const recorded = new Map(mark.units.map(({ unitId, covers }) => [unitId, covers]));
    return held.every(({ unitId, covers }) => recorded.get(unitId) === covers);
  }

  /** Each register at the front of a thread's open cascade, with where its work stands there. */
  frontWork(place: ThreadPlace): FrontWork[] {
    const thread = this.threadAt(place);
    if (thread == null || thread.resolution != null) return [];
    const live = this.live();
    const cascade = this.cascade(place);
    const answers = standingReviewAnswers(thread, cascade);
    const checked = new Map<string, string>();
    for (const answer of answers) for (const { unitId, covers } of answer.checked) checked.set(unitId, covers);
    const placeOf = (unitId: string): string | null => {
      const store = live.storeOfItem(parseUnitId(unitId).itemId);
      const register = store?.unitState(unitId)?.register;
      return store == null || register == null ? null : doneMarkKey({ scopeId: live.project.idOf(store), register });
    };
    const noted = new Set(openNotes(thread, cascade).flatMap(({ body }) => (body.kind === "pointer" ? [] : [placeOf(notedUnitId(body))])));
    return this.front(place).map((front) => {
      const key = doneMarkKey(front);
      const mark = cascade.doneMarks.find((each) => doneMarkKey(each) === key);
      const done = mark != null && this.markCounts(thread, mark, this.heldIn(place, front));
      const reviewed = front.unsettled.every((unitId) => checked.get(unitId) === this.coversNow(unitId));
      const state: FrontState = !done || noted.has(key) ? "to write" : reviewed ? "to sign" : "to review";
      return { scopeId: front.scopeId, register: front.register, units: front.units, state, done };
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
    const request: ParkRequest = { id: newId(), agentId, at: new Date().toISOString(), threads: [...threads], decided: null };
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

  /**
   * The items a resolved thread's cascade changed, in the order it first
   * changed them: each that a change of the cascade's set to a version the
   * item has had since, as its history keeps it, or has now. A change an
   * undo took back, or one that parking set aside and resolving dropped,
   * left no such version, so it does not count; a later change of the item
   * by another thread does not take it away.
   */
  changedByResolved(place: ThreadPlace): string[] {
    const live = this.live();
    const reached = new Map<string, Set<string>>();
    for (const { changes } of this.cascade(place).writes) {
      for (const { itemId, after } of changes) reached.set(itemId, (reached.get(itemId) ?? new Set()).add(revisionOf(after)));
    }
    return [...reached].flatMap(([itemId, revisions]) => {
      const stored = live.storeOfItem(itemId)?.storedIndex.get(itemId)?.item;
      const now = live.versionOf(itemId);
      if (stored == null || now == null) return [];
      const had = revisions.has(revisionOf(now)) || stored.history.some(({ version }) => revisions.has(revisionOf(version)));
      return had ? [itemId] : [];
    });
  }

  /** The replies of a thread that are Review answers and still stand, by message id. */
  reviewAnswerIds(place: ThreadPlace): string[] {
    const thread = this.threadAt(place);
    return thread == null ? [] : standingReviewAnswers(thread, this.cascade(place)).map(({ messageId }) => messageId);
  }

  /**
   * The units a thread proposes now, each with the Review answer that checked
   * it: those of the units it could propose, unsigned, that one act can sign,
   * as things are or once the others it proposes are signed, in the order
   * that act signs them.
   */
  proposed(place: ThreadPlace): Proposed[] {
    const thread = this.threadAt(place);
    if (thread == null) return [];
    return this.inOneAct(proposalCandidates(this.coversNow, thread, this.cascade(place))).map(({ unit }) => unit);
  }

  /**
   * The units a thread leaves out of its proposal only because they rest on
   * units with a finding or a choice open in it, each with those units: each
   * unit it could propose, unsigned, that one act could sign once those were
   * signed too, as things are or once the others it proposes are signed, and
   * the noted units it rests on, through others of that act or directly.
   */
  waiting(place: ThreadPlace): { unitId: string; on: string[] }[] {
    const thread = this.threadAt(place);
    if (thread == null) return [];
    const cascade = this.cascade(place);
    const candidates = proposalCandidates(this.coversNow, thread, cascade);
    const proposed = new Set(this.inOneAct(candidates).map(({ unitId }) => unitId));
    const noted = new Set(openNotes(thread, cascade).flatMap(({ body }) => (body.kind === "pointer" ? [] : [notedUnitId(body)])));
    if (noted.size === 0) return [];
    const withNoted = this.inOneAct([...candidates, ...[...noted].map((unitId) => ({ unitId }))]);
    const taken = new Map(withNoted.map((unit) => [unit.unitId, unit]));
    const restsOn = (unitId: string) => unitRestsOn(taken.get(unitId)!.holder, unitId).filter((id) => id !== unitId && taken.has(id));
    return withNoted.flatMap(({ unitId }) => {
      if (proposed.has(unitId) || noted.has(unitId)) return [];
      const on = new Set<string>();
      const seen = new Set([unitId]);
      const waiting = [...restsOn(unitId)];
      while (waiting.length > 0) {
        const next = waiting.shift()!;
        if (seen.has(next)) continue;
        seen.add(next);
        if (noted.has(next)) on.add(next);
        waiting.push(...restsOn(next));
      }
      return on.size === 0 ? [] : [{ unitId, on: [...on] }];
    });
  }

  /** Those of `units` that are unsigned and that one act can sign, as things are or once the others it signs are signed, each with the module or the product level holding it, in the order that act signs them. */
  private inOneAct<Unit extends { unitId: string }>(units: readonly Unit[]): { unitId: string; unit: Unit; holder: Store }[] {
    const live = this.live();
    const unsigned = units.flatMap((unit) => {
      const holder = live.storeOfItem(parseUnitId(unit.unitId).itemId);
      return holder == null || unitSigned(holder, unit.unitId) ? [] : [{ unitId: unit.unitId, unit, holder }];
    });
    return signableInOneAct(
      unsigned,
      ({ unitId, holder }, signedFirst) => holder.signableInSet(unitId, signedFirst),
      ({ unitId, holder }) => unitRestsOn(holder, unitId),
    );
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

  /** The units an open thread's cascade, not parked, holds that are not signed yet, each with the module or the product level holding it. */
  unsignedHeld(place: ThreadPlace): { unitId: string; store: Store }[] {
    return [...(this.live().holdOf(place.threadId)?.units ?? [])].flatMap(([unitId, store]) => {
      const state = store.unitState(unitId);
      if (state == null) return [];
      const signed = state.kind === "item" ? state.signsAs == null : state.signatureCounts;
      return signed ? [] : [{ unitId, store }];
    });
  }

  /** Why an open thread cannot be resolved now: its cascade, not parked, holds units not signed yet; null when it can be. */
  resolveProblem(place: ThreadPlace): UnitText | null {
    const live = this.live();
    const hold = live.holdOf(place.threadId);
    if (hold == null) return null;
    // Named from the thread's module or product level, so a unit of another one carries its name.
    const unsigned = this.unsignedHeld(place).map(({ unitId, store }) => ({ ...hold.cascade.store.namedUnit(unitId), scopeId: live.project.idOf(store) }));
    if (unsigned.length === 0) return null;
    const named = unsigned.length > 5 ? unitText`${joinedUnitText(unsigned.slice(0, 5), ", ")} and ${unsigned.length - 5} more` : joinedUnitText(unsigned, ", ");
    return unitText`The thread still holds what is not signed: ${named}. Sign it first, or park the thread and then resolve it, which drops its unsigned changes.`;
  }

  /** Every item the open project stores now, by id, with its kind and version, as an action is about to change them; and the thread whose cascade holds each held item. */
  snapshot(): ProjectItems {
    const live = this.live();
    const holders = new Map<string, ThreadPlace>();
    for (const hold of live.holds()) for (const itemId of hold.items) holders.set(itemId, hold.cascade.place);
    return { items: itemsOf(live.project), holders, coveringHolders: coveringHoldersOf(live), overlaps: live.overlapsNow(), holds: live.holds() };
  }

  /**
   * The cascades the changes of the spec owner's action, made since
   * `before`, join: each change to an item a cascade held before it, or
   * holds once it is made, such as an item added on a held item, joins that
   * cascade; each change that puts out of date an item a cascade held
   * before it, or holds once it is made, joins that cascade too; and so
   * does each change to an item a coverage or an impact that cascade held
   * before it, or holds once it is made, rests on, such as a requirement
   * referencing a need whose coverage the cascade holds, or to one that left
   * such a coverage or impact without a signature that counts. A change
   * joining two cascades makes their Holds overlap, which refuses it. Says
   * too whether it changed any item.
   */
  specOwnerJoins(before: ProjectItems): { byThread: Map<string, { place: ThreadPlace; changes: MadeChange[] }>; changedAny: boolean } {
    const live = this.live();
    const now = itemsOf(live.project);
    const byThread = new Map<string, { place: ThreadPlace; changes: MadeChange[] }>();
    let changedAny = false;
    const holderOf = (itemId: string) => before.holders.get(itemId) ?? live.holdOfUnit(itemId)?.cascade.place ?? null;
    const coveringHoldersNow = coveringHoldersOf(live);
    for (const itemId of new Set([...before.items.keys(), ...now.keys()])) {
      const was = before.items.get(itemId) ?? null;
      const is = now.get(itemId) ?? null;
      if (sameVersion(was?.version ?? null, is?.version ?? null)) continue;
      changedAny = true;
      const places = new Map<string, ThreadPlace>();
      for (const heldId of [itemId, ...live.outOfDateThrough(itemId)]) {
        const place = holderOf(heldId);
        if (place != null) places.set(threadKey(place), place);
      }
      // A held coverage or impact resting on the item changes with it, as it was before the change and as it is now.
      for (const place of [...(before.coveringHolders.get(itemId) ?? []), ...(coveringHoldersNow.get(itemId) ?? [])]) places.set(threadKey(place), place);
      if (places.size === 0) continue;
      // An item gone with its change, such as one never signed that was removed, is removed as of the version it had.
      const after = is?.version ?? versionIn(was!.version.scope, { ...was!.version, removed: true });
      for (const [key, place] of places) {
        const entry = byThread.get(key) ?? { place, changes: [] };
        entry.changes.push({ itemId, kind: (is ?? was)!.kind, before: was?.version ?? null, after });
        byThread.set(key, entry);
      }
    }
    return { byThread, changedAny };
  }

  /** The spec owner's action changed items: each change joins the cascade `specOwnerJoins` gives it. */
  joinSpecOwnerChanges(before: ProjectItems): void {
    for (const { place, changes } of this.specOwnerJoins(before).byThread.values()) this.noteWork(place, { kind: "spec owner" }, null, changes);
  }

  /** Each thread with a cascade the record keeps, as kept. */
  entries(): [string, CascadeRecord][] {
    return Object.entries(this.kept);
  }
}
