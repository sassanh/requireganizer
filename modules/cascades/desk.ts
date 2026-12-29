import { observable, runInAction } from "mobx";

import type { AgentId } from "agents/record";
import type { StateChanges } from "history";
import { joinedUnitText, type NamedUnit, unitText, type UnitText, UserFacingError } from "lib/errors";
import { PRODUCT_LEVEL_ID, type ProjectStore, scopeDisplayName, workflowOf } from "modules";
import type { ProjectState } from "storage";
import type { Store } from "store";
import { newId } from "utilities";
import { type ItemVersion, parseUnitId, REMOVED_ITEM, revisionOf, signableInOneAct, type Thread, unitRestsOn } from "workflow";

import { type ChangedItem, changedItems, changedSince, isParked, latestChecks, openNotes, type ParkedChange, parkedChangesOf, type Proposed, proposalCandidates, removedVersion, sameVersion, standingReviewAnswers, stands } from "./cascade";
import { type BehindRegister, type BlockedRegister, blockedOutside, type FrontRegister, isOutOfDate, isUncovered, readyRegisters, unsettledRegisters, waitsIn } from "./front";
import { type Hold, namedUnits, type Overlap, ProjectCascades, unitSigned } from "./holds";
import { notedUnitId, type NotedUnit } from "./notes";
import {
  type CascadeNote,
  type CascadeRecord,
  cascadeIn,
  type CascadesRecord,
  type ChangeAuthor,
  type CheckedUnit,
  type DoneMark,
  EMPTY_RECORD,
  type MadeChange,
  type NoteBody,
  type ParkRequest,
  parseStoredCascades,
  type RegisterAt,
  registerAtKey,
  type ReviewAnswer,
  storedCascadesRecord,
  type ThreadPlace,
  threadKey,
  type UnitThen,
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
  /** The threads that were frozen, by id. */
  frozen: ReadonlySet<string>;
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

/** Another state of the project, by which units and threads are named where the project as it is lacks them. */
interface OtherState {
  state: ProjectState;
  /** What the items those units and threads are on say in it, by id. */
  texts: ReadonlyMap<string, string>;
}

/** What an agent's reply gives a cascade besides its text: its findings, choices and pointer, the ids of the open notes it withdraws, for a Review answer every unit it checked, and the registers it marks done. */
export interface GivenReply {
  notes: readonly NoteBody[];
  withdrawn: readonly string[];
  reviewAnswer: { checked: CheckedUnit[] } | null;
  done?: readonly RegisterAt[];
}

/**
 * Whose turn it is in a register at a cascade's front, going by what is
 * missing there now, never by what happened last. A "done" speaks of what is
 * left to write, and a review of the text, so each counts until what it
 * speaks of changes.
 */
export enum FrontState {
  /** The agent's turn: a finding or a choice open there has no "done" after it, whatever else is left to write there. */
  NeedsAddressing = "needs addressing",
  /** The agent's turn: anything else there is left to write that no "done" came after. */
  NeedsUpdate = "needs update",
  /** The reviewer's turn: nothing is left to write, but a unit there was not reviewed as it is now, or a finding or a choice is still open there. */
  ReadyForReview = "ready for review",
  /** The spec owner's turn: nothing is left to write or to review. */
  ReadyToSign = "ready to sign",
}

/** What a register at a cascade's front asks an agent for. */
export enum FrontAsk {
  /** To write what is left to write there, what is found there to address included. */
  Update = "update",
  /** To review what was written there. */
  Review = "review",
}

/** What a register at a cascade's front asks an agent for, by whose turn it is there; null where it asks an agent for nothing. */
export const FRONT_ASKS: Readonly<Record<FrontState, FrontAsk | null>> = {
  [FrontState.NeedsAddressing]: FrontAsk.Update,
  [FrontState.NeedsUpdate]: FrontAsk.Update,
  [FrontState.ReadyForReview]: FrontAsk.Review,
  [FrontState.ReadyToSign]: null,
};

/** A finding or a choice open in a thread: its id, the agent that gave it, and whether a "done" answered it since. */
export interface OpenNote {
  id: string;
  agentId: AgentId;
  answered: boolean;
}

/**
 * A register a cascade has work in: the items out of date there and the
 * items of an earlier stage nothing there covers, by id, each but those a
 * "done" was said with as they are now; and the findings and choices open
 * there. Only the last are given for a register not at the front.
 */
export interface RegisterWork extends RegisterAt {
  outOfDate: string[];
  uncovered: string[];
  notes: OpenNote[];
}

/** A register at a cascade's front, with whose turn it is there; the findings and choices open there include those on an item its units rest on, whose own register is not at the front. */
export interface FrontWork extends RegisterWork {
  state: FrontState;
}

/**
 * A register holding something the spec owner can sign that was reviewed:
 * the unsigned units there, each as the latest Review answer that checked it
 * left it, with no finding or choice open on it. `together` are those one
 * act can sign; `oneByOne` those of the cascade that are signable, but not
 * in a set, such as where the register's definition does not let them be.
 */
export interface RegisterToSign extends RegisterAt {
  together: string[];
  oneByOne: string[];
}

/**
 * The work of a thread's cascade: its front, and off it, the registers with
 * a finding or a choice to address that no register at the front has open:
 * of each module or the product level, the earliest such stage, while the
 * thread can write there, and each other such register. A stage after the
 * front's cannot be written in yet, so what is found there waits for the
 * front to reach it. A register whose items can rest on something the
 * cascade holds unsettled in another register is given in neither, but as
 * behind that register, if it would be in one of them otherwise. Beside
 * these, every register with something reviewed to sign, whatever else is
 * left there; and every register where something the cascade holds waits
 * only for signatures on items outside it.
 */
export interface CascadeWork {
  front: FrontWork[];
  offFront: RegisterWork[];
  behind: BehindRegister[];
  toSign: RegisterToSign[];
  blocked: BlockedRegister[];
}

/** The registers a cascade's work is asked for in, as its front lists them: what is found off the front is addressed as what is found at it. */
export function frontRows({ front, offFront }: Pick<CascadeWork, "front" | "offFront">): FrontWork[] {
  return [...front, ...offFront.map((line): FrontWork => ({ ...line, state: FrontState.NeedsAddressing }))];
}

/** A parked change as an unpark reads it: the pair, the item's version now, null for none, and whether that is no longer its version before the change. */
export type ParkedChangeNow = ParkedChange & { now: ItemVersion | null; conflicting: boolean };

/**
 * What Cascades keeps beside a project, and every rule on cascades that
 * reads it: the writes, notes, Review answers and requests to park of each
 * thread, kept through `keep` apart from the project's history, which
 * changes it only with an import in place of the project; and, for a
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
    this.keep(storedCascadesRecord(record));
    this.changed();
  }

  /** A project opened, or an import in place of it was made, taken back or redone, with what is kept beside it. */
  load(value: unknown): void {
    runInAction(() => this.box.set(parseStoredCascades(value)));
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

  /** A thread named as `threadLabel` names it, with the unit it is on as the page shows it, as its chip; read in `other` when only that state holds it. */
  namedThreadLabel(place: ThreadPlace, other: OtherState | null = null): UnitText {
    const project = this.project();
    const store = project == null ? null : this.cascadesOf(project).storeWithId(place.scopeId);
    const known = store?.threads.find(({ id }) => id === place.threadId);
    const from = known == null ? other : null;
    const content = place.scopeId === PRODUCT_LEVEL_ID ? from?.state.productLevel : from?.state.modules.find(({ id }) => id === place.scopeId)?.content;
    const thread = known ?? content?.threads.find(({ id }) => id === place.threadId);
    if (project == null || thread == null) return unitText`a thread no longer there`;
    const scope = scopeDisplayName(from?.state ?? project, place.scopeId);
    const on =
      thread.unitId == null
        ? workflowOf(place.scopeId).register(thread.register).label
        : thread.removedUnit != null
          ? `${thread.removedUnit.name} (removed)`
          : this.namedUnitIn(place.scopeId, thread.unitId, from);
    return unitText`${scope == null ? "" : `${scope}: `}thread on ${on}`;
  }

  /** A unit as the open project names it, shown as its chip, or, on an item it does not name, by what that item says, in `other` when given. */
  private namedUnitIn(scopeId: string, unitId: string, other: OtherState | null): NamedUnit | string {
    const { itemId } = parseUnitId(unitId);
    const holder = this.live().storeWithId(scopeId);
    if (holder?.itemNameOf(itemId) != null) return { ...holder.namedUnit(unitId), scopeId };
    return (other == null ? this.live().storeOfItem(itemId)?.textOf(itemId) : other.texts.get(itemId)) ?? REMOVED_ITEM;
  }

  /** `state`, which the project shows now, as `units` and `threads` are named by it once the project shows another again. */
  shownState(state: ProjectState, { units, threads }: Pick<StateChanges, "units" | "threads">): OtherState {
    const live = this.live();
    const itemIds = [...units, ...threads.flatMap((place) => this.threadAt(place) ?? [])].flatMap(({ unitId }) => (unitId == null ? [] : [parseUnitId(unitId).itemId]));
    return { state, texts: new Map(itemIds.map((itemId) => [itemId, live.storeOfItem(itemId)?.textOf(itemId) ?? REMOVED_ITEM])) };
  }

  /**
   * What `changes` names, in one text, the first few and the rest counted:
   * modules, then units and threads, but those of a module that comes or
   * goes itself. Each is named as the open project names it, or, for what
   * that one lacks, as `other`, the state the changes lead to, gives it: an
   * item by what it says, which names the coverages and impacts on it too.
   */
  namedChanges({ modulesEnabled, modules, units, threads }: StateChanges, other: OtherState): UnitText {
    const projects = [this.live().project, other.state];
    const whole = new Set(modules.flatMap(({ scopeId, change }) => (change === "rename" ? [] : [scopeId])));
    const inShown = <Change extends { scopeId: string }>(changed: readonly Change[]) => changed.filter(({ scopeId }) => !whole.has(scopeId));
    const namedOfUnits = inShown(units).map(({ scopeId, unitId }) => this.namedUnitIn(scopeId, unitId, other));
    return namedUnits([
      ...(modulesEnabled == null ? [] : ["turning modules on"]),
      ...modules.map(({ scopeId }) => `“${projects.map((each) => scopeDisplayName(each, scopeId)).find((name) => name != null)}”`),
      ...new Set(namedOfUnits.map((unit) => (typeof unit === "string" ? `“${unit}”` : unit))),
      ...inShown(threads).map((place) => unitText`“${this.namedThreadLabel(place, other)}”`),
    ]);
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
              ...cascade.notes.map((note) => (messageId != null && given.withdrawn.includes(note.id) ? { ...note, closed: { how: "withdrawn" as const, at, messageId } } : note)),
              ...given.notes.map((body) => ({ id: newId(), agentId, at, messageId, body, closed: null })),
            ],
    });
    if (agentId == null || messageId == null || (done.length === 0 && given?.reviewAnswer == null)) return;
    // What the reply says is done or reviewed is read once its changes and withdrawals count, and never speaks of what it finds itself.
    const written = this.cascade(place);
    const earlier = this.notesByRegister(place).filter((note) => note.messageId !== messageId);
    const reviewed = new Set((given?.reviewAnswer?.checked ?? []).flatMap(({ unitId }) => this.registerOf(unitId) ?? []).map(registerAtKey));
    const left = earlier.filter((note) => note.agentId === agentId && [...note.openIn].some((key) => reviewed.has(key))).map(({ id }) => id);
    this.saveCascade(place, {
      ...written,
      reviewAnswers: given?.reviewAnswer == null ? written.reviewAnswers : [...written.reviewAnswers, { messageId, agentId, at, ...given.reviewAnswer, left }],
      doneMarks: [
        ...written.doneMarks,
        ...done.map(({ scopeId, register }): DoneMark => {
          const key = registerAtKey({ scopeId, register });
          return { scopeId, register, by: { kind: "agent", agentId }, at, messageId, units: this.heldIn(place, { scopeId, register }), answers: earlier.filter(({ openIn }) => openIn.has(key)).map(({ id }) => id) };
        }),
      ],
    });
  }

  /**
   * What `look` finds while the record counts these changes among what their
   * cascades changed, as carrying out a change being tried would leave it; the
   * record is then as it was, and nothing of this is kept.
   */
  counting<Result>(joined: readonly { place: ThreadPlace; changes: readonly MadeChange[] }[], look: () => Result): Result {
    const { kept } = this;
    const at = new Date().toISOString();
    const counted = Object.fromEntries(
      joined.map(({ place, changes }): [string, CascadeRecord] => {
        const cascade = this.cascade(place);
        return [threadKey(place), { ...cascade, writes: [...cascade.writes, { by: { kind: "spec owner" }, at, messageId: null, changes: [...changes] }] }];
      }),
    );
    return runInAction(() => {
      try {
        this.box.set({ ...kept, ...counted });
        return look();
      } finally {
        this.box.set(kept);
      }
    });
  }

  /** A Review request, by its message, was given to an agent to check these units: each is kept as it is now, in place of what an agent given it before was to check, which is what the Review answer to it speaks of. */
  noteReviewAsked(place: ThreadPlace, messageId: string, unitIds: readonly string[]): void {
    const cascade = this.cascade(place);
    this.saveCascade(place, { ...cascade, reviewsAsked: [...cascade.reviewsAsked.filter((asked) => asked.messageId !== messageId), { messageId, units: this.asNow(unitIds) }] });
  }

  /** Each unit the Review answers of a thread checked, by id, with what a signature on it covered when the agent of the latest of them that checked it was given it. */
  checkedText(place: ThreadPlace): Map<string, string> {
    const thread = this.threadAt(place);
    return new Map(thread == null ? [] : [...latestChecks(thread, this.cascade(place))].map(([unitId, { covers }]) => [unitId, covers]));
  }

  /** The units the agent a Review request was last given to was to check, each as it was then. */
  reviewAsked(place: ThreadPlace, messageId: string): UnitThen[] {
    return this.cascade(place).reviewsAsked.find((asked) => asked.messageId === messageId)?.units ?? [];
  }

  // Whose turn it is.

  /** Those of some units that are still there, with what a signature on each would cover now. */
  private asNow(unitIds: readonly string[]): UnitThen[] {
    return unitIds.flatMap((unitId) => {
      const covers = this.coversNow(unitId);
      return covers == null ? [] : [{ unitId, covers }];
    });
  }

  /** Every unit a thread's cascade holds in a register now, as it is. */
  private heldIn(place: ThreadPlace, at: RegisterAt): UnitThen[] {
    const live = this.live();
    return this.asNow([...(live.holdOf(place.threadId)?.units ?? [])].flatMap(([unitId, store]) => (live.project.idOf(store) === at.scopeId && store.unitState(unitId)?.register === at.register ? [unitId] : [])));
  }

  /** The front of a thread's open cascade: its registers with work on signed ground that wait for no other register of it; none for a cascade that holds nothing, such as a parked one. */
  front(place: ThreadPlace): FrontRegister[] {
    const { ready, waitsFor } = this.workLeft(place);
    return ready.filter((at) => waitsFor(at).length === 0);
  }

  /** What is left in a thread's cascade: the registers where it holds something unsettled, whether the thread can write in a register, the registers with work on signed ground, and which others a register waits for. */
  private workLeft(place: ThreadPlace) {
    const live = this.live();
    const unsettled = unsettledRegisters(live, place.threadId);
    const openToWrites = this.openToWrites(place);
    return { unsettled, openToWrites, ready: readyRegisters(unsettled, openToWrites), waitsFor: waitsIn(unsettled, live.canRestOn, (itemId) => this.registerOf(itemId)) };
  }

  /** Whether a register is open to the writes made for a thread, in the open project, or in another state of it given by its cascades. */
  private openToWrites(place: ThreadPlace, cascades = this.live()): (at: RegisterAt) => boolean {
    return ({ scopeId, register }) => cascades.closedToWrites(scopeId, place.threadId, register) == null;
  }

  /** The registers an agent can mark done for a thread whether or not its write changes them: those at the cascade's front, those the thread can write in that wait for another register, and those holding what a finding or a choice open in the thread is on. */
  markableRegisters(place: ThreadPlace): RegisterAt[] {
    const { unsettled, openToWrites, ready, waitsFor } = this.workLeft(place);
    const noted = this.openNotes(place).flatMap(({ body }) => (body.kind === "pointer" ? [] : (this.registerOf(notedUnitId(body)) ?? [])));
    return [...ready, ...unsettled.filter((at) => waitsFor(at).length > 0 && openToWrites(at)), ...noted];
  }

  /**
   * Of `units`, each as a move in the history changes it, those that do not
   * belong to a thread's cascade as `cascades`, those of the project before
   * or after the move, give it. A unit it holds there belongs to it. So does
   * an item outside it that it waits for there, when all the move changes is
   * that item's signature, or whether its signed removal took it out.
   */
  outsideOf(place: ThreadPlace, units: StateChanges["units"], cascades: ProjectCascades): StateChanges["units"] {
    const held = cascades.holdOf(place.threadId)?.units;
    const left = units.filter(({ unitId }) => held?.has(unitId) !== true);
    if (left.length === 0) return left;
    const awaited = new Set(blockedOutside(unsettledRegisters(cascades, place.threadId), this.openToWrites(place, cascades)).flatMap(({ by }) => by));
    const signsOnly = (unit: StateChanges["units"][number]) =>
      unit.change === "change" ? !unit.content && unit.scope == null && unit.place == null : cascades.versionOf(unit.unitId)?.removed === true;
    return left.filter((unit) => !awaited.has(unit.unitId) || !signsOnly(unit));
  }

  /** The register holding a unit now; null for a unit gone, or on an item of an archived module, whose registers have no work. */
  private registerOf(unitId: string): RegisterAt | null {
    const live = this.live();
    const store = live.workStoreOf(parseUnitId(unitId).itemId);
    const register = store?.unitState(unitId)?.register;
    return store == null || register == null ? null : { scopeId: live.project.idOf(store), register };
  }

  /** Every item some units rest on, directly or through other items. */
  private restOn(unitIds: readonly string[]): Set<string> {
    const live = this.live();
    const found = new Set<string>();
    const waiting = [...unitIds];
    while (waiting.length > 0) {
      const unitId = waiting.pop()!;
      const store = live.workStoreOf(parseUnitId(unitId).itemId);
      if (store == null) continue;
      for (const itemId of unitRestsOn(store, unitId)) {
        if (found.has(itemId)) continue;
        found.add(itemId);
        waiting.push(itemId);
      }
    }
    return found;
  }

  /** Whether an item has a version now, or had it since, as its history keeps it; an undo that takes a change back leaves no such version. */
  private hasHad(itemId: string, version: ItemVersion): boolean {
    const live = this.live();
    const item = live.storeOfItem(itemId)?.storedIndex.get(itemId)?.item;
    return item != null && (sameVersion(live.versionOf(itemId), version) || item.history.some((kept) => sameVersion(kept.version, version)));
  }

  /**
   * The findings and choices open in a thread, each with its own register and
   * the registers it is open in now: its own, and, for one on an item whose
   * register is not among the cascade's registers with work on signed
   * ground, `ready`, each of these whose unsettled units rest on the item.
   * Those of them that wait for another register count too, so that a "done"
   * given there answers it. One on a unit gone, or of an
   * archived module, is open in no register.
   */
  private notesByRegister(place: ThreadPlace, ready = this.workLeft(place).ready): (CascadeNote & { own: RegisterAt; openIn: Set<string> })[] {
    const open = this.openNotes(place).filter(({ body }) => body.kind !== "pointer");
    if (open.length === 0) return [];
    const lines = new Map(ready.map((line) => [registerAtKey(line), line]));
    const restedOn = new Map<string, Set<string>>();
    const restsOn = (key: string, line: FrontRegister, itemId: string): boolean => {
      const items = restedOn.get(key) ?? this.restOn(line.unsettled);
      restedOn.set(key, items);
      return items.has(itemId);
    };
    return open.flatMap((note) => {
      const { body } = note;
      const own = body.kind === "pointer" ? null : this.registerOf(notedUnitId(body));
      if (body.kind === "pointer" || own == null) return [];
      const openIn = new Set([registerAtKey(own)]);
      if (!lines.has(registerAtKey(own)) && body.unit == null) for (const [key, line] of lines) if (restsOn(key, line, body.itemId)) openIn.add(key);
      return [{ ...note, own, openIn }];
    });
  }

  /** Whether a "done" answered a finding or a choice, once for every register it is open in: one of `marks` answers it, given since the agent that gave it last said it holds, by giving it or by leaving it open in a Review answer of `reviews`. */
  private isAnswered(note: CascadeNote, marks: readonly DoneMark[], reviews: readonly ReviewAnswer[]): boolean {
    const held = reviews.reduce((latest, { at, left }) => (left.includes(note.id) && at > latest ? at : latest), note.at);
    return marks.some(({ at, answers }) => at >= held && answers.includes(note.id));
  }

  /**
   * The registers, by key, where an agent changed an item for a cascade with
   * no "done" since for the register it changed it in, or the one holding it
   * now if it moved. A change an undo took back does not count, nor does one
   * the spec owner signed, or signed a later version of.
   */
  private unsaidChanges(cascade: CascadeRecord, marks: readonly DoneMark[]): Set<string> {
    const live = this.live();
    const doneAt = new Map<string, string>();
    for (const mark of marks) if (mark.at > (doneAt.get(registerAtKey(mark)) ?? "")) doneAt.set(registerAtKey(mark), mark.at);
    const registers = new Set<string>();
    for (const { by, at, changes } of cascade.writes) {
      if (by.kind !== "agent") continue;
      for (const { itemId, kind, after } of changes) {
        const store = live.workStoreOf(itemId);
        if (store == null) continue;
        const madeIn = after.scope == null ? store : (live.storeWithId(after.scope) ?? store);
        const changedIn = registerAtKey({ scopeId: live.project.idOf(madeIn), register: madeIn.workflow.registerOfKind(kind) });
        const now = this.registerOf(itemId);
        // An item no register holds any more, such as a draft removed again, was last in the one it was removed from.
        const key = now == null ? changedIn : registerAtKey(now);
        if (registers.has(key) || [changedIn, key].some((each) => (doneAt.get(each) ?? "") >= at)) continue;
        const signedAt = store.storedIndex.get(itemId)?.item.signature?.at ?? "";
        if (at > signedAt && !live.versionSigned(itemId) && this.hasHad(itemId, after)) registers.add(key);
      }
    }
    return registers;
  }

  /** The done marks of a thread that count: those of the replies it still holds. */
  standingDoneMarks(place: ThreadPlace): DoneMark[] {
    const thread = this.threadAt(place);
    return thread == null ? [] : this.cascade(place).doneMarks.filter(({ messageId }) => stands(thread, messageId));
  }

  /** The work of a thread's cascade, worked out from what is there now, never kept; none for a thread that is resolved or parked. */
  work(place: ThreadPlace): CascadeWork {
    const thread = this.threadAt(place);
    if (thread == null || thread.resolution != null || isParked(thread)) return { front: [], offFront: [], behind: [], toSign: [], blocked: [] };
    const live = this.live();
    const cascade = this.cascade(place);
    const marks = this.standingDoneMarks(place);
    const reviews = standingReviewAnswers(thread, cascade);
    const { unsettled, openToWrites, ready, waitsFor } = this.workLeft(place);
    const waits = (at: RegisterAt) => waitsFor(at).length > 0;
    const notes = this.notesByRegister(place, ready).map((note) => ({ ...note, answered: this.isAnswered(note, marks, reviews) }));
    const noteOf = ({ id, agentId, answered }: OpenNote): OpenNote => ({ id, agentId, answered });
    const checked = this.checkedText(place);
    const unsaid = this.unsaidChanges(cascade, marks);
    const front = ready.filter((line) => !waits(line)).map((line): FrontWork => {
      const key = registerAtKey(line);
      const here = notes.filter(({ openIn }) => openIn.has(key));
      const said = new Set(marks.flatMap((mark) => (registerAtKey(mark) === key ? mark.units.map(({ unitId, covers }) => `${unitId} ${covers}`) : [])));
      const left = (needsWriting: (store: Store, unitId: string) => boolean): string[] =>
        line.unsettled.flatMap((unitId) => {
          const { itemId } = parseUnitId(unitId);
          return needsWriting(live.workStoreOf(itemId)!, unitId) && !said.has(`${unitId} ${this.coversNow(unitId)}`) ? [itemId] : [];
        });
      const outOfDate = left(isOutOfDate);
      const uncovered = left(isUncovered);
      const needsUpdate = unsaid.has(key) || outOfDate.length > 0 || uncovered.length > 0;
      const reviewed = here.length === 0 && line.unsettled.every((unitId) => checked.get(unitId) === this.coversNow(unitId));
      const state = here.some(({ answered }) => !answered) ? FrontState.NeedsAddressing : needsUpdate ? FrontState.NeedsUpdate : reviewed ? FrontState.ReadyToSign : FrontState.ReadyForReview;
      return { scopeId: line.scopeId, register: line.register, outOfDate, uncovered, notes: here.map(noteOf), state };
    });
    /** The registers holding what a finding or a choice to address is on that none of `lines` has open: of each module or the product level, the earliest such stage, while the thread can write there, and each other such register. */
    const off = (lines: readonly RegisterAt[]): RegisterWork[] => {
      const at = new Set(lines.map(registerAtKey));
      return live.project.scopesTakingPart.flatMap((store) => {
        const scopeId = live.project.idOf(store);
        const due = notes.filter(({ own, openIn, answered }) => !answered && own.scopeId === scopeId && ![...openIn].some((key) => at.has(key)));
        if (due.length === 0) return [];
        const { workflow } = store;
        const registers = workflow.registerIds.filter((register) => due.some(({ own }) => own.register === register));
        const stage = registers.find((register) => workflow.isStage(register));
        return registers
          .filter((register) => (workflow.isStage(register) ? register === stage && openToWrites({ scopeId, register }) : true))
          .map((register) => ({ scopeId, register, outOfDate: [], uncovered: [], notes: due.filter(({ own }) => own.register === register).map(noteOf) }));
      });
    };
    const blocked = blockedOutside(unsettled, openToWrites);
    const first = new Set([...front, ...blocked.filter((at) => !waits(at))].map(registerAtKey));
    const behind = [...ready, ...off(ready)].flatMap(({ scopeId, register }): BehindRegister[] => {
      const after = waitsFor({ scopeId, register }).filter((at) => first.has(registerAtKey(at)));
      return after.length === 0 ? [] : [{ scopeId, register, after }];
    });
    return { front, offFront: off(front).filter((at) => !waits(at)), behind, toSign: this.toSign(place, thread, cascade), blocked };
  }

  /** The registers with something reviewed to sign in an open thread, in the order the project shows them. */
  private toSign(place: ThreadPlace, thread: Thread, cascade: CascadeRecord): RegisterToSign[] {
    const live = this.live();
    const held = live.holdOf(place.threadId)?.units;
    const noted = new Set(openNotes(thread, cascade).flatMap(({ body }) => (body.kind === "pointer" ? [] : [notedUnitId(body)])));
    const candidates = new Map(proposalCandidates(this.coversNow, thread, cascade).map((unit) => [unit.unitId, unit]));
    const reviewed = new Map<string, string[]>();
    for (const [unitId, { covers }] of latestChecks(thread, cascade)) {
      const at = noted.has(unitId) || this.coversNow(unitId) !== covers ? null : this.registerOf(unitId);
      if (at != null) reviewed.set(registerAtKey(at), [...(reviewed.get(registerAtKey(at)) ?? []), unitId]);
    }
    return live.project.scopesTakingPart.flatMap((store) => {
      const scopeId = live.project.idOf(store);
      return store.workflow.registerIds.flatMap((register): RegisterToSign[] => {
        const unitIds = reviewed.get(registerAtKey({ scopeId, register })) ?? [];
        // Signed by themselves, so what rests on another register's unsigned units waits for those.
        const together = this.inOneAct(unitIds.flatMap((unitId) => candidates.get(unitId) ?? [])).map(({ unitId }) => unitId);
        const oneByOne = unitIds.filter((unitId) => !together.includes(unitId) && held?.has(unitId) === true && store.signable(unitId));
        return together.length + oneByOne.length === 0 ? [] : [{ scopeId, register, together, oneByOne }];
      });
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

  /** What a signature on a unit of the open project would cover now; null for a unit no longer there, or on an item of an archived module, which takes none. */
  readonly coversNow = (unitId: string): string | null => this.live().workStoreOf(parseUnitId(unitId).itemId)?.signingCovers(unitId) ?? null;

  /**
   * The findings, choices and pointers open in a thread, for the page and
   * agents alike. While a module is archived, a finding or a choice on what
   * it holds is no work, so it is left out, and a pointer leads only to its
   * other units; bringing the module back brings them back.
   */
  openNotes(place: ThreadPlace): CascadeNote[] {
    const thread = this.threadAt(place);
    if (thread == null) return [];
    const live = this.live();
    return openNotes(thread, this.cascade(place)).flatMap((note): CascadeNote[] => {
      const { body } = note;
      if (body.kind !== "pointer") return live.isArchived(body.itemId) ? [] : [note];
      const places = body.places.filter(({ unitId }) => !live.isArchived(parseUnitId(unitId).itemId));
      return places.length === body.places.length ? [note] : places.length === 0 ? [] : [{ ...note, body: { ...body, places } }];
    });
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
    const reached = new Map<string, ItemVersion[]>();
    for (const { changes } of this.cascade(place).writes) for (const { itemId, after } of changes) reached.set(itemId, [...(reached.get(itemId) ?? []), after]);
    return [...reached].flatMap(([itemId, versions]) => (versions.some((version) => this.hasHad(itemId, version)) ? [itemId] : []));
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
      const holder = live.workStoreOf(parseUnitId(unit.unitId).itemId);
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
    return [...(this.live().holdOf(place.threadId)?.units ?? [])].flatMap(([unitId, store]) => (unitSigned(store, unitId) ? [] : [{ unitId, store }]));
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

  /** What the open project holds as an action is about to change it: every item it stores, by id, with its kind and version, and what its cascades hold and keep frozen. */
  snapshot(): ProjectItems {
    const live = this.live();
    const holders = new Map<string, ThreadPlace>();
    for (const hold of live.holds()) for (const itemId of hold.items) holders.set(itemId, hold.cascade.place);
    return { items: itemsOf(live.project), holders, coveringHolders: coveringHoldersOf(live), overlaps: live.overlapsNow(), holds: live.holds(), frozen: new Set(live.frozenNow().keys()) };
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
      const after = is?.version ?? removedVersion(was!.version);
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
