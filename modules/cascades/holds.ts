import { joinedUnitText, type NamedUnit, unitText, type UnitText } from "lib/errors";
import type { ProjectStore } from "modules";
import type { Store } from "store";
import { type ItemVersion, type Scope, type Thread, type ThreadWorkRules, unitRestsOn, viewsOf } from "workflow";

import { type ChangedItem, changedItems, isParked, type ParkedChange, parkedChangesOf, sameVersion } from "./cascade";
import { cascadeIn, type CascadesRecord, type ThreadPlace, threadKey } from "./record";

/** An open thread of the project, with what its cascade has changed now and, while it is parked, its parked changes. */
export interface OpenCascade {
  place: ThreadPlace;
  key: string;
  thread: Thread;
  /** The module or the product level holding the thread. */
  store: Store;
  parked: ParkedChange[] | null;
  changed: ChangedItem[];
  /** Those of `changed` whose change is not signed: what its Hold starts from, a signed change being the spec's. */
  unsigned: ChangedItem[];
}

/** What one cascade holds: its thread, the items under its Hold, and every unit under it, each with the module or the product level holding it. */
export interface Hold {
  cascade: OpenCascade;
  items: Set<string>;
  units: Map<string, Store>;
}

/** Two open cascades whose Holds would share units, each named by its thread's key, in order, with the units both would hold. */
export interface Overlap {
  keys: readonly [string, string];
  units: string[];
}

const NONE: ReadonlySet<string> = new Set();

/** How many unit labels a refusal names before it counts the rest. */
const NAMED_UNITS = 3;

/** Units named in a sentence, the first few each by itself and the rest counted. */
function namedUnits(units: readonly NamedUnit[]): UnitText {
  const named = units.slice(0, NAMED_UNITS);
  const rest = units.length - named.length;
  const list = rest > 0 ? [...named, `${rest} more`] : named;
  return list.length <= 1 ? joinedUnitText(list, "") : unitText`${joinedUnitText(list.slice(0, -1), ", ")} and ${list.at(-1)!}`;
}

/** Every item reached from `roots` through the items that rest on each, directly or through other items, `roots` included, each once; an item `admits` refuses is neither reached nor gone through. */
export function restingClosure(roots: Iterable<string>, linkersOf: (itemId: string) => readonly string[], admits: (itemId: string) => boolean = () => true): string[] {
  const reached = new Set<string>();
  const waiting = [...roots];
  while (waiting.length > 0) {
    const itemId = waiting.pop()!;
    if (reached.has(itemId) || !admits(itemId)) continue;
    reached.add(itemId);
    waiting.push(...linkersOf(itemId));
  }
  return [...reached];
}

/** The coverages and impacts of a module or the product level whose signatures would cover an item `covered` says it covers, each with the first such item it covers. */
export function coveringUnits(scope: Pick<Scope, "workflow" | "coverageUnits" | "impactUnits">, covered: (itemId: string) => boolean): { unitId: string; itemId: string }[] {
  return scope.workflow.registerIds.flatMap((register) => {
    if (!scope.workflow.isStage(register)) return [];
    return [
      ...scope.coverageUnits(register).flatMap(({ unitId, itemId, referencing }) => {
        const first = [itemId, ...referencing].find(covered);
        return first == null ? [] : [{ unitId, itemId: first }];
      }),
      ...scope.impactUnits(register).flatMap(({ unitId, itemId }) => (covered(itemId) ? [{ unitId, itemId }] : [])),
    ];
  });
}

/** Whether a unit is signed as its scope holds it now: an item whose signature covers its version and the versions it rests on, a coverage or an impact whose signature counts; a unit gone counts as signed. */
export function unitSigned(store: Pick<Scope, "unitState">, unitId: string): boolean {
  const state = store.unitState(unitId);
  if (state == null) return true;
  return state.kind === "item" ? state.signsAs == null : state.signatureCounts;
}

/**
 * The cascades of one project store, as the record of `record` keeps them
 * beside it: each open thread's changes, what each open cascade that is not
 * parked holds, and the rules the workflow follows for them. Everything is
 * derived from the project and the record, and worked out again when either
 * changes.
 */
export class ProjectCascades implements ThreadWorkRules {
  private readonly scopeIndex: () => { byItem: Map<string, Store>; byId: Map<string, Store> };
  private readonly openCascades: () => Map<string, OpenCascade>;
  private readonly heldUnits: () => { byUnit: Map<string, Hold>; byThread: Map<string, Hold> };
  private readonly keptByOpen: () => ReadonlySet<string>;
  /** What each Hold takes once an act signs the items of a set, by the set the act is asked about. */
  private readonly heldAfterAct = new WeakMap<ReadonlySet<string>, Map<string, ReadonlySet<string>>>();
  private readonly overlapsAsIs: () => Map<string, Overlap>;

  constructor(
    readonly project: ProjectStore,
    /** The record of the project's cascades; observable, so that what is derived from it follows it. */
    private readonly record: () => CascadesRecord,
  ) {
    // Cached as the project's own views are, and ended with the project store.
    const views = viewsOf(project);
    this.scopeIndex = views.cachedView(() => {
        const byItem = new Map<string, Store>();
        const byId = new Map<string, Store>();
        for (const store of project.allScopes) {
          byId.set(project.idOf(store), store);
          for (const id of store.storedIndex.keys()) byItem.set(id, store);
        }
        return { byItem, byId };
    });
    this.openCascades = views.cachedView(() => {
        const cascades = new Map<string, OpenCascade>();
        const kept = this.record();
        for (const store of project.allScopes) {
          const scopeId = project.idOf(store);
          for (const thread of store.threads) {
            if (thread.resolution != null) continue;
            const place = { scopeId, threadId: thread.id };
            const cascade = cascadeIn(kept, place);
            const changed = changedItems(cascade, (itemId) => this.versionOf(itemId));
            cascades.set(thread.id, {
              place,
              key: threadKey(place),
              thread,
              store,
              parked: parkedChangesOf(thread),
              changed,
              unsigned: changed.filter(({ itemId }) => !this.versionSigned(itemId)),
            });
          }
        }
        return cascades;
    });
    this.heldUnits = views.cachedView(() => this.workOutHolds());
    this.overlapsAsIs = views.cachedView(() => this.overlaps());
    this.keptByOpen = views.cachedView(() => new Set(this.allOpen().flatMap(({ changed }) => changed.map(({ itemId }) => itemId))));
  }

  /** The module or the product level storing an item; null for an item none stores. */
  storeOfItem(itemId: string): Store | null {
    return this.scopeIndex().byItem.get(itemId) ?? null;
  }

  /** The module or the product level the project holds under an id; null for none. */
  storeWithId(scopeId: string): Store | null {
    return this.scopeIndex().byId.get(scopeId) ?? null;
  }

  /** An item's version now, wherever the project stores it; null for one it stores nowhere. */
  versionOf(itemId: string): ItemVersion | null {
    return this.storeOfItem(itemId)?.versionOf(itemId) ?? null;
  }

  /** Whether an item is signed as it is now, wherever the project stores it; an item gone counts as signed. */
  private itemSigned(itemId: string): boolean {
    const store = this.storeOfItem(itemId);
    return store == null || unitSigned(store, itemId);
  }

  /** The open thread with this id, with its cascade; null for one that is resolved or gone. */
  open(threadId: string): OpenCascade | null {
    return this.openCascades().get(threadId) ?? null;
  }

  /** Every open thread, with its cascade. */
  allOpen(): OpenCascade[] {
    return [...this.openCascades().values()];
  }

  /** What an open cascade that is not parked holds; null for none. */
  holdOf(threadId: string): Hold | null {
    const open = this.open(threadId);
    return open == null ? null : (this.heldUnits().byThread.get(open.key) ?? null);
  }

  /** Every open cascade's Hold. */
  holds(): Hold[] {
    return [...this.heldUnits().byThread.values()];
  }

  /** The Hold a unit is under; null for one under none. */
  holdOfUnit(unitId: string): Hold | null {
    return this.heldUnits().byUnit.get(unitId) ?? null;
  }

  /**
   * Each open cascade's Hold: the items its unsigned changes added, changed
   * or removed, every item resting on one of them, directly or through other
   * items, every item its changes put out of date until it is signed again
   * with every item resting on that one, and every coverage and impact whose
   * signature would cover any of these items. Holds never overlap, since
   * every write and unparking that would make them overlap is refused; the
   * cascades are gone through in a fixed order only so that a unit two would
   * hold, as only a change made outside Requireganizer can make one, stays
   * with one of them.
   */
  private workOutHolds(): { byUnit: Map<string, Hold>; byThread: Map<string, Hold> } {
    const byUnit = new Map<string, Hold>();
    const byThread = new Map<string, Hold>();
    const byItem = new Map<string, Hold>();
    const holding = this.allOpen()
      .filter(({ parked }) => parked == null)
      .sort((left, right) => left.key.localeCompare(right.key));
    if (holding.length === 0) return { byUnit, byThread };
    const linkersOf = this.linkersOf();
    for (const cascade of holding) {
      const hold: Hold = { cascade, items: new Set(), units: new Map() };
      // An item another cascade holds is neither held again nor gone through.
      for (const itemId of this.heldItems(cascade, linkersOf, [], (itemId) => !byItem.has(itemId))) {
        byItem.set(itemId, hold);
        hold.items.add(itemId);
        const store = this.storeOfItem(itemId);
        if (store != null) {
          hold.units.set(itemId, store);
          byUnit.set(itemId, hold);
        }
      }
      if (hold.items.size > 0) byThread.set(cascade.key, hold);
    }
    if (byItem.size === 0) return { byUnit, byThread };
    for (const store of this.project.allScopes) {
      for (const { unitId, itemId } of coveringUnits(store, (covered) => byItem.has(covered))) {
        const hold = byItem.get(itemId)!;
        hold.units.set(unitId, store);
        byUnit.set(unitId, hold);
      }
    }
    return { byUnit, byThread };
  }

  /**
   * The items a cascade's Hold takes, as the project is now, with the items
   * of `changing` counted among its unsigned changes: those changes, every
   * item resting on one of them, directly or through other items; the items
   * its signed changes put out of date, through items not signed since, and
   * every item resting on one of those until it is signed again. An item
   * `admits` refuses is neither taken nor gone through. With `signedFirst`,
   * its items count as signed, as an act that signs them leaves them.
   */
  private heldItems(cascade: OpenCascade, linkersOf: (itemId: string) => readonly string[], changing: readonly string[], admits: (itemId: string) => boolean = () => true, signedFirst: ReadonlySet<string> = NONE): string[] {
    const unsigned = new Set([...cascade.unsigned.map(({ itemId }) => itemId), ...changing].filter((itemId) => !signedFirst.has(itemId)));
    const taken = new Set(restingClosure(unsigned, linkersOf, admits));
    // What its signed changes put out of date stays held, with what rests on it, until it is signed again: an item resting on one is released once that one is signed.
    const signedChanges = cascade.changed.flatMap(({ itemId }) => (unsigned.has(itemId) ? [] : [itemId]));
    const outOfDate = signedChanges.flatMap((changed) => linkersOf(changed).filter((itemId) => !taken.has(itemId) && admits(itemId) && !signedFirst.has(itemId) && this.putOutOfDateBy(itemId, changed)));
    for (const itemId of restingClosure(outOfDate, linkersOf, (itemId) => !taken.has(itemId) && admits(itemId))) taken.add(itemId);
    return [...taken];
  }

  /**
   * Whether an item is out of date through a change of `changed`: unchanged
   * since it was signed, its signature resting on another version of
   * `changed` than the one there is. Read from the versions alone, since
   * whether a thread on the item keeps it from being approved depends on
   * what cascades hold.
   */
  private putOutOfDateBy(itemId: string, changed: string): boolean {
    return this.storeOfItem(itemId)?.outOfDateThrough(itemId, changed) === true;
  }

  /** The items a change of an item put out of date, as the project is now: each linking to it whose signature is out of date through it. */
  outOfDateThrough(itemId: string): string[] {
    return this.linkersOf()(itemId).filter((linker) => this.putOutOfDateBy(linker, itemId));
  }

  /** The overlaps of the open cascades' Holds as the project is now, which only a change made outside Requireganizer leaves. */
  overlapsNow(): ReadonlyMap<string, Overlap> {
    return this.overlapsAsIs();
  }

  /**
   * Every pair of open cascades whose Holds, each worked out on its own,
   * would share a unit as the project is now: with the items of `changing`
   * counted among the unsigned changes of the cascade of each thread it
   * names, and the cascades of `holding` holding though parked, as when
   * they are about to be unparked; each cascade still with the changes
   * `asBefore` gives it, when given, as the open cascades were before a
   * change being tried, which may set an item another cascade changed to
   * another version. Each pair is named by its threads' keys, in order, with
   * the units both would hold.
   */
  overlaps(changing: ReadonlyMap<string, readonly string[]> = new Map(), holding: ReadonlySet<string> = new Set(), asBefore: readonly OpenCascade[] | null = null): Map<string, Overlap> {
    const cascades = (asBefore == null ? this.allOpen() : this.keepingChanges(asBefore)).filter(({ parked, key }) => parked == null || holding.has(key));
    const found = new Map<string, Overlap>();
    if (cascades.length < 2) return found;
    const linkersOf = this.linkersOf();
    const holdersOf = new Map<string, Set<string>>();
    for (const cascade of cascades) {
      for (const itemId of this.heldItems(cascade, linkersOf, changing.get(cascade.key) ?? [])) holdersOf.set(itemId, new Set([...(holdersOf.get(itemId) ?? []), cascade.key]));
    }
    const note = (unitId: string, keys: ReadonlySet<string>) => {
      const sorted = [...keys].sort();
      for (const [index, left] of sorted.entries()) {
        for (const right of sorted.slice(index + 1)) {
          const pair = `${left}\n${right}`;
          const overlap = found.get(pair) ?? { keys: [left, right] as const, units: [] };
          overlap.units.push(unitId);
          found.set(pair, overlap);
        }
      }
    };
    for (const [itemId, keys] of holdersOf) if (keys.size > 1) note(itemId, keys);
    for (const store of this.project.allScopes) {
      for (const register of store.workflow.registerIds) {
        if (!store.workflow.isStage(register)) continue;
        for (const { unitId, itemId, referencing } of store.coverageStates(register)) {
          const keys = new Set([itemId, ...referencing].flatMap((covered) => [...(holdersOf.get(covered) ?? [])]));
          if (keys.size > 1) note(unitId, keys);
        }
        for (const { unitId, itemId } of store.impactStates(register)) {
          const keys = holdersOf.get(itemId);
          if (keys != null && keys.size > 1) note(unitId, keys);
        }
      }
    }
    return found;
  }

  /** Each open cascade, keeping each item it changed as `before` had it, so that another version set since takes none of its changes from it. */
  private keepingChanges(before: readonly OpenCascade[]): OpenCascade[] {
    const was = new Map(before.map((cascade) => [cascade.key, cascade]));
    return this.allOpen().map((cascade) => {
      const earlier = was.get(cascade.key);
      if (earlier == null) return cascade;
      const kept = new Set(earlier.changed.map(({ itemId }) => itemId));
      const changed = [...earlier.changed, ...cascade.changed.filter(({ itemId }) => !kept.has(itemId))];
      const wasUnsigned = new Set(earlier.unsigned.map(({ itemId }) => itemId));
      // An unsigned change stays unsigned unless the item still has a version the cascade gave it and that version is signed now.
      const own = ({ itemId, reached }: ChangedItem) => {
        const now = this.versionOf(itemId);
        return now != null && reached.some((version) => sameVersion(version, now));
      };
      return { ...cascade, changed, unsigned: changed.filter((item) => (wasUnsigned.has(item.itemId) && !own(item)) || !this.versionSigned(item.itemId)) };
    });
  }

  /**
   * The items linking to an item, in every module and the product level, in
   * the order the project keeps them. Each scope's own index is read only
   * for the items asked about, so a change in one module does not build a
   * merged index of all of them again.
   */
  private linkersOf(): (itemId: string) => string[] {
    const scopes = this.project.allScopes;
    return (itemId) => scopes.flatMap((store) => store.linkingItems().get(itemId) ?? []);
  }

  // The rules the workflow follows for threads and the units cascades hold.

  blocksWhatItIsOn(threadId: string): boolean {
    const open = this.open(threadId);
    return open == null || (open.parked == null && open.changed.length === 0 && this.frozenBy(threadId) == null);
  }

  /**
   * The cascade that keeps an open thread frozen: the thread's own cascade
   * has no change, parked or not, and that other cascade holds the unit
   * the thread is on. Null for a thread that is not frozen.
   */
  frozenBy(threadId: string): OpenCascade | null {
    const open = this.open(threadId);
    const unitId = open?.thread.unitId ?? null;
    if (open == null || open.parked != null || open.changed.length > 0 || unitId == null) return null;
    const holder = this.holdOfUnit(unitId)?.cascade ?? null;
    return holder == null || holder.thread.id === threadId ? null : holder;
  }

  holdingThread(unitId: string): string | null {
    return this.holdOfUnit(unitId)?.cascade.thread.id ?? null;
  }

  /**
   * For each unit a cascade holds that it did not change itself, the items
   * the cascade changed through which it holds the unit: those the unit
   * rests on, directly or through other items under the Hold; for a
   * coverage or an impact, those of the items it covers.
   */
  heldThrough(threadId: string): Map<string, string[]> {
    const hold = this.holdOf(threadId);
    const through = new Map<string, Set<string>>();
    if (hold == null) return new Map();
    const linkersOf = this.linkersOf();
    const changed = new Set(hold.cascade.unsigned.map(({ itemId }) => itemId));
    // Through every item the cascade changed: an unsigned change holds what rests on it, a signed one what it put out of date.
    for (const root of hold.cascade.changed.map(({ itemId }) => itemId)) {
      for (const itemId of restingClosure([root], linkersOf, (linked) => linked === root || hold.items.has(linked))) {
        if (itemId !== root && !changed.has(itemId)) through.set(itemId, new Set([...(through.get(itemId) ?? []), root]));
      }
    }
    const roots = (itemId: string) => (changed.has(itemId) ? [itemId] : [...(through.get(itemId) ?? [])]);
    for (const [unitId, store] of hold.units) {
      const state = store.unitState(unitId);
      if (state == null || state.kind === "item") continue;
      through.set(unitId, new Set((state.kind === "coverage" ? [state.itemId, ...state.referencing] : [state.itemId]).filter((itemId) => hold.items.has(itemId)).flatMap(roots)));
    }
    return new Map([...through].map(([unitId, items]) => [unitId, [...items]]));
  }

  /** The units a Hold has in a register's basis: in the stages that register of `store` builds on, directly or through other stages, not signed yet. */
  private unsignedBelow(hold: Hold, store: Store, register: string): string[] {
    const stage = store.workflow.asStage(register);
    if (stage == null) return [];
    const below = new Set(store.workflow.upstreamStages(stage));
    return [...hold.units].flatMap(([unitId, holder]) => {
      if (holder !== store) return [];
      const state = holder.unitState(unitId);
      return state != null && below.has(state.register) && !unitSigned(holder, unitId) ? [unitId] : [];
    });
  }

  /** A thread's messages are never held up: a thread takes them whether or not its stage is closed, as a parked or a frozen thread's are refused apart from its own rules. */
  closedToMessages(): string | null {
    return null;
  }

  /**
   * A stage is open to the writes made for a thread while every unit its
   * cascade holds in the stages that stage builds on is signed; nothing
   * outside the cascade closes it. A thread with no Hold, such as a parked
   * one, is open everywhere.
   */
  closedToWrites(scopeId: string | null, threadId: string, register: string): UnitText | null {
    const hold = this.holdOf(threadId);
    const store = scopeId == null ? null : this.storeWithId(scopeId);
    if (hold == null || store == null || !store.workflow.isRegister(register)) return null;
    const unsigned = this.unsignedBelow(hold, store, register);
    if (unsigned.length === 0) return null;
    return unitText`${store.workflow.register(register).label} is closed to this thread's writes until what its cascade holds in the stages it builds on is signed: ${namedUnits(unsigned.map((unitId) => store.namedUnit(unitId)))}.`;
  }

  /**
   * A unit a cascade holds can be signed as soon as every item it rests on
   * is signed, whatever else is unsigned, and a removal at once, since it
   * rests on nothing; the items of `signedFirst` count as signed, as an act
   * that signs them first leaves them.
   */
  closedToSigning(unitId: string, signedFirst: ReadonlySet<string> = NONE): string | UnitText | null {
    const hold = this.holdOfUnit(unitId);
    const store = hold?.units.get(unitId);
    const state = store?.unitState(unitId);
    if (hold == null || store == null || state == null) return null;
    // A unit the act releases from the Hold follows the stage rule from then on.
    if (signedFirst.size > 0 && !this.heldOnceSigned(hold, store, unitId, signedFirst)) return store.stageClosed(state.register, "signing");
    const unsigned = unitRestsOn(store, unitId).filter((itemId) => {
      if (signedFirst.has(itemId)) return false;
      const holder = this.storeOfItem(itemId);
      return holder != null && !unitSigned(holder, itemId);
    });
    if (unsigned.length === 0) return null;
    return unitText`${store.namedUnit(unitId)} can be signed once what it rests on is signed: ${namedUnits(unsigned.map((itemId) => store.namedLink(itemId)))}.`;
  }

  /**
   * Whether a Hold still holds a unit once the items of `signedFirst`, other
   * than the unit itself, are signed: an item its changes or what they put
   * out of date still reach, or one it changed or put out of date itself; a
   * coverage or an impact covering an item left unsigned and still held.
   */
  private heldOnceSigned(hold: Hold, store: Store, unitId: string, signedFirst: ReadonlySet<string>): boolean {
    const held = this.heldAfter(hold, signedFirst);
    const state = store.unitState(unitId);
    if (state?.kind === "item") {
      // Signing the item itself is not counted: until it is signed, a change of it, or one that put it out of date, still holds it.
      return held.has(unitId) || hold.cascade.unsigned.some(({ itemId }) => itemId === unitId) || hold.cascade.changed.some(({ itemId }) => this.putOutOfDateBy(unitId, itemId));
    }
    return unitRestsOn(store, unitId).some((itemId) => {
      if (signedFirst.has(itemId)) return false;
      const holder = this.holdOfUnit(itemId);
      return holder != null && (holder !== hold || held.has(itemId));
    });
  }

  /** The items a Hold takes once the items of `signedFirst` are signed, worked out once for each act. */
  private heldAfter(hold: Hold, signedFirst: ReadonlySet<string>): ReadonlySet<string> {
    let byHold = this.heldAfterAct.get(signedFirst);
    if (byHold == null) {
      byHold = new Map();
      this.heldAfterAct.set(signedFirst, byHold);
    }
    let held = byHold.get(hold.cascade.key);
    if (held == null) {
      // Signing only releases: what another cascade holds, or none, is not taken.
      held = new Set(this.heldItems(hold.cascade, this.linkersOf(), [], (itemId) => hold.items.has(itemId), signedFirst));
      byHold.set(hold.cascade.key, held);
    }
    return held;
  }

  /** The items an open thread's own work changed, kept after they leave their registers while that work may still bring them back. */
  keptItems(): ReadonlySet<string> {
    return this.keptByOpen();
  }

  /**
   * The unsigned changes of an open cascade, each as the pair parking keeps:
   * an item whose current version its signature does not cover, from the
   * version its signature covers, where that is one the cascade's change
   * reached, since a signed change stays, or else from its version before
   * the cascade's change; to its version now.
   */
  unsignedChanges(threadId: string): ParkedChange[] {
    return (this.open(threadId)?.changed ?? []).flatMap(({ itemId, kind, before, reached }): ParkedChange[] => {
      const store = this.storeOfItem(itemId);
      const stored = store?.storedIndex.get(itemId);
      const after = store?.versionOf(itemId);
      if (store == null || stored == null || after == null || this.versionSigned(itemId)) return [];
      const { signature } = stored.item;
      const signedStep = signature == null ? undefined : reached.find((version) => sameVersion(version, signature.version));
      return [{ itemId, kind, before: signedStep ?? before, after }];
    });
  }

  /** Whether an item's version now is the one its signature covers, or the project no longer stores it: a change of it so signed is the spec's, whichever cascade made it. */
  private versionSigned(itemId: string): boolean {
    const store = this.storeOfItem(itemId);
    const stored = store?.storedIndex.get(itemId);
    if (store == null || stored == null) return true;
    const { signature } = stored.item;
    return signature != null && signature.covers === store.revisionOf(itemId);
  }

  /** Whether a thread is open and parked. */
  isParked(threadId: string): boolean {
    const open = this.open(threadId);
    return open != null && isParked(open.thread);
  }
}
