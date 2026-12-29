import { comparer } from "mobx";

import { joinedUnitText, type NamedUnit, unitText, type UnitText } from "lib/errors";
import type { ProjectStore } from "modules";
import type { Store } from "store";
import { type ItemVersion, parseUnitId, type Scope, type Thread, type ThreadWorkRules, unitRestsOn, viewsOf } from "workflow";

import { type ChangedItem, changedItems, isParked, type ParkedChange, parkedChangesOf, sameVersion } from "./cascade";
import { cascadeIn, type CascadesRecord, registerAtKey, type ThreadPlace, threadKey } from "./record";

/** An open thread of the project, with what its cascade has changed now and, while it is parked, its parked changes. */
export interface OpenCascade {
  place: ThreadPlace;
  key: string;
  thread: Thread;
  /** The module or the product level holding the thread. */
  store: Store;
  parked: ParkedChange[] | null;
  /** Every item it changed, those of an archived module among them. */
  everChanged: ChangedItem[];
  /** Those of `everChanged` that are its work: while a module is archived, none of its items is. */
  changed: ChangedItem[];
  /** Those of `changed` whose change is not signed: what its Hold starts from, a signed change being the spec's. */
  unsigned: ChangedItem[];
}

/** What one cascade holds: its thread, the items under its Hold, none when it holds only coverages and impacts, and every unit under it, each with the module or the product level holding it. */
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

/** How many units a text names before it counts the rest. */
const NAMED_UNITS = 3;

/** Units, or what else is named among them, in a sentence, the first few each by itself and the rest counted. */
export function namedUnits(units: readonly (string | NamedUnit | UnitText)[]): UnitText {
  const named = units.slice(0, NAMED_UNITS);
  const rest = units.length - named.length;
  const list = rest > 0 ? [...named, `${rest} more`] : named;
  return list.length <= 1 ? joinedUnitText(list, "") : unitText`${joinedUnitText(list.slice(0, -1), ", ")} and ${list.at(-1)!}`;
}

/** Everything reached from `roots` by going on from each to what `next` gives for it, such as from items to every item resting on one of them, directly or through other items; `roots` included, each once. One `admits` refuses is neither reached nor gone through. */
export function reachedFrom(roots: Iterable<string>, next: (id: string) => readonly string[], admits: (id: string) => boolean = () => true): string[] {
  const reached = new Set<string>();
  const waiting = [...roots];
  while (waiting.length > 0) {
    const id = waiting.pop()!;
    if (reached.has(id) || !admits(id)) continue;
    reached.add(id);
    waiting.push(...next(id));
  }
  return [...reached];
}

/** A coverage or an impact as a Hold takes it: the items its signature would cover, and those through which it is left without a signature that counts, none while its signature counts. */
interface CoveringUnit {
  unitId: string;
  covers: readonly string[];
  leftUnsignedThrough: readonly string[];
}

/** The coverages and impacts of a module or the product level, read without their standing. */
function coveringUnits(scope: Pick<Scope, "workflow" | "coverageUnits" | "impactUnits" | "leftUnsignedThrough">): CoveringUnit[] {
  return scope.workflow.registerIds.flatMap((register) => {
    if (!scope.workflow.isStage(register)) return [];
    const left = scope.leftUnsignedThrough(register);
    return [
      ...scope.coverageUnits(register).map(({ unitId, itemId, referencing }) => ({ unitId, covers: [itemId, ...referencing] })),
      ...scope.impactUnits(register).map(({ unitId, itemId }) => ({ unitId, covers: [itemId] })),
    ].map((unit) => ({ ...unit, leftUnsignedThrough: left.get(unit.unitId) ?? [] }));
  });
}

/** What the first of `ids` that `byId` knows is under there; null when it knows none. */
function firstOf<Value>(ids: readonly string[], byId: ReadonlyMap<string, Value>): Value | null {
  for (const id of ids) {
    const value = byId.get(id);
    if (value != null) return value;
  }
  return null;
}

/** Whether a unit is signed as its scope holds it now: an item whose signature covers its version and the versions it rests on, a coverage or an impact whose signature counts; a unit gone counts as signed. */
export function unitSigned(store: Pick<Scope, "unitState">, unitId: string): boolean {
  const state = store.unitState(unitId);
  if (state == null) return true;
  return state.kind === "item" ? state.signsAs == null : state.signatureCounts;
}

/** The items a unit rests on that are not signed, those of `signedFirst` counted as signed. */
export function unsignedUnder(store: Store, unitId: string, storeOfItem: (itemId: string) => Store | null, signedFirst: ReadonlySet<string> = NONE): string[] {
  return unitRestsOn(store, unitId).filter((itemId) => {
    if (signedFirst.has(itemId)) return false;
    const holder = storeOfItem(itemId);
    return holder != null && !unitSigned(holder, itemId);
  });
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
  /** The items an open cascade's Hold starts from, by its thread's id: those it changed with the change unsigned, and those its changes put out of date. */
  private readonly startsFrom: (threadId: string) => ReadonlySet<string>;
  private readonly keptByOpen: () => ReadonlySet<string>;
  private readonly overlapsAsIs: () => Map<string, Overlap>;
  /**
   * The registers of the project, by key, that a register's items can rest
   * on, directly or through other registers, by the key of that register: by
   * the links they may have, not those they have now, since a writer may
   * give an item another link at any time.
   */
  readonly canRestOn: (register: string) => ReadonlySet<string>;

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
        for (const store of project.scopesTakingPart) {
          const scopeId = project.idOf(store);
          for (const thread of store.threads) {
            if (thread.resolution != null) continue;
            const place = { scopeId, threadId: thread.id };
            const cascade = cascadeIn(kept, place);
            const everChanged = changedItems(cascade, (itemId) => this.versionOf(itemId));
            const changed = everChanged.filter(({ itemId }) => !this.isArchived(itemId));
            cascades.set(thread.id, {
              place,
              key: threadKey(place),
              thread,
              store,
              parked: parkedChangesOf(thread),
              everChanged,
              changed,
              unsigned: changed.filter(({ itemId }) => !this.versionSigned(itemId)),
            });
          }
        }
        return cascades;
    });
    this.heldUnits = views.cachedView(() => this.workOutHolds());
    this.startsFrom = views.keyedView((threadId: string) => {
      const { unsigned = [], changed = [] } = this.open(threadId) ?? {};
      return new Set([...unsigned.map(({ itemId }) => itemId), ...changed.flatMap(({ itemId }) => this.outOfDateThrough(itemId))]);
    });
    this.overlapsAsIs = views.cachedView(() => this.overlaps());
    this.keptByOpen = views.cachedView(() => new Set(this.allOpen().flatMap(({ everChanged }) => everChanged.map(({ itemId }) => itemId))));
    // Compared by content, so what is reached is worked out again only once a module, or what it may depend on, comes or goes.
    const directly = views.cachedView(
      () =>
        new Map(
          project.scopesTakingPart.flatMap((store) =>
            store.workflow.registerIds.map((register): [string, string[]] => [
              registerAtKey({ scopeId: project.idOf(store), register }),
              [...store.restablePlaces(register)].flatMap(([scope, registers]) => {
                const scopeId = project.scopeIdOf(scope)!;
                return [...registers].map((each) => registerAtKey({ scopeId, register: each }));
              }),
            ]),
          ),
        ),
      comparer.structural,
    );
    this.canRestOn = views.keyedView((register: string) => new Set(reachedFrom([register], (each) => directly().get(each) ?? [])));
  }

  /** The module or the product level storing an item, archived modules included, for naming it and reading its versions; null for an item none stores. */
  storeOfItem(itemId: string): Store | null {
    return this.scopeIndex().byItem.get(itemId) ?? null;
  }

  /** The module or the product level storing an item that can be a thread's work; null for an item none stores, and for one of an archived module, of which nothing is work. */
  workStoreOf(itemId: string): Store | null {
    return this.isArchived(itemId) ? null : this.storeOfItem(itemId);
  }

  /** Whether an archived module stores an item. */
  isArchived(itemId: string): boolean {
    return this.project.scopeOf(itemId)?.takesPart === false;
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
   * with every item resting on that one, every coverage and impact whose
   * signature would cover any of these items, and every coverage and impact
   * one of its changes, signed or not, left without a signature that counts,
   * until it is signed. Holds never overlap, since
   * every write and unparking that would make them overlap is refused; the
   * cascades are gone through in a fixed order only so that a unit two would
   * hold, as only a change made outside Requireganizer can make one, stays
   * with one of them.
   */
  private workOutHolds(): { byUnit: Map<string, Hold>; byThread: Map<string, Hold> } {
    const byUnit = new Map<string, Hold>();
    const byThread = new Map<string, Hold>();
    const byItem = new Map<string, Hold>();
    const byChanged = new Map<string, Hold>();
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
        const store = this.workStoreOf(itemId);
        if (store != null) {
          hold.units.set(itemId, store);
          byUnit.set(itemId, hold);
        }
      }
      for (const { itemId } of cascade.changed) if (!byChanged.has(itemId)) byChanged.set(itemId, hold);
      if (hold.items.size > 0) byThread.set(cascade.key, hold);
    }
    if (byChanged.size === 0) return { byUnit, byThread };
    for (const store of this.project.scopesTakingPart) {
      for (const { unitId, covers, leftUnsignedThrough } of coveringUnits(store)) {
        const hold = firstOf(covers, byItem) ?? firstOf(leftUnsignedThrough, byChanged);
        if (hold == null) continue;
        hold.units.set(unitId, store);
        byUnit.set(unitId, hold);
        byThread.set(hold.cascade.key, hold);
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
   * `admits` refuses is neither taken nor gone through.
   */
  private heldItems(cascade: OpenCascade, linkersOf: (itemId: string) => readonly string[], changing: readonly string[], admits: (itemId: string) => boolean = () => true): string[] {
    const unsigned = new Set([...cascade.unsigned.map(({ itemId }) => itemId), ...changing]);
    const taken = new Set(reachedFrom(unsigned, linkersOf, admits));
    // What its signed changes put out of date stays held, with what rests on it, until it is signed again: an item resting on one is released once that one is signed.
    const signedChanges = cascade.changed.flatMap(({ itemId }) => (unsigned.has(itemId) ? [] : [itemId]));
    const outOfDate = signedChanges.flatMap((changed) => linkersOf(changed).filter((itemId) => !taken.has(itemId) && admits(itemId) && this.putOutOfDateBy(itemId, changed)));
    for (const itemId of reachedFrom(outOfDate, linkersOf, (itemId) => !taken.has(itemId) && admits(itemId))) taken.add(itemId);
    return [...taken];
  }

  /**
   * Whether an item, signed or not, is out of date through a change of
   * `changed`: `changed` differs from the version of it the item rests on.
   * Read from the versions alone, since
   * whether a thread on the item keeps it from being approved depends on
   * what cascades hold.
   */
  private putOutOfDateBy(itemId: string, changed: string): boolean {
    return this.workStoreOf(itemId)?.outOfDateThrough(itemId, changed) === true;
  }

  /** The items a change of an item put out of date, as the project is now: each linking to it that is out of date through it. */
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
   * they are about to be unparked; each cascade still with the units
   * `heldBefore` gives it, the Holds as they were before a change being
   * tried, which may set what another cascade holds to another version and
   * so take it from that cascade's own changes. Each pair is named by its
   * threads' keys, in order, with the units both would hold.
   */
  overlaps(changing: ReadonlyMap<string, readonly string[]> = new Map(), holding: ReadonlySet<string> = new Set(), heldBefore: readonly Hold[] = []): Map<string, Overlap> {
    const cascades = this.allOpen().filter(({ parked, key }) => parked == null || holding.has(key));
    const found = new Map<string, Overlap>();
    if (cascades.length < 2) return found;
    const linkersOf = this.linkersOf();
    const holdersOf = new Map<string, Set<string>>();
    const changersOf = new Map<string, Set<string>>();
    const add = (keysOf: Map<string, Set<string>>, id: string, key: string) => keysOf.set(id, (keysOf.get(id) ?? new Set()).add(key));
    for (const cascade of cascades) {
      const { key, changed } = cascade;
      const also = changing.get(key) ?? [];
      for (const itemId of this.heldItems(cascade, linkersOf, also)) add(holdersOf, itemId, key);
      for (const itemId of [...changed.map((change) => change.itemId), ...also]) add(changersOf, itemId, key);
    }
    for (const store of this.project.scopesTakingPart) {
      for (const { unitId, covers, leftUnsignedThrough } of coveringUnits(store)) {
        for (const itemId of covers) for (const key of holdersOf.get(itemId) ?? []) add(holdersOf, unitId, key);
        for (const itemId of leftUnsignedThrough) for (const key of changersOf.get(itemId) ?? []) add(holdersOf, unitId, key);
      }
    }
    const holdingNow = new Set(cascades.map(({ key }) => key));
    for (const { cascade, units } of heldBefore) if (holdingNow.has(cascade.key)) for (const unitId of units.keys()) add(holdersOf, unitId, cascade.key);
    for (const [unitId, keys] of holdersOf) {
      const sorted = [...keys].sort();
      for (const [index, left] of sorted.entries()) {
        for (const right of sorted.slice(index + 1)) {
          const pair = `${left}\n${right}`;
          const overlap = found.get(pair) ?? { keys: [left, right] as const, units: [] };
          overlap.units.push(unitId);
          found.set(pair, overlap);
        }
      }
    }
    return found;
  }

  /**
   * The items linking to an item, in every module not archived and the
   * product level, in the order the project keeps them; none for an item of
   * an archived module, through which nothing is held. Each scope's own index is read only
   * for the items asked about, so a change in one module does not build a
   * merged index of all of them again.
   */
  private linkersOf(): (itemId: string) => string[] {
    const scopes = this.project.scopesTakingPart;
    return (itemId) => (this.isArchived(itemId) ? [] : scopes.flatMap((store) => store.linkingItems().get(itemId) ?? []));
  }

  // The rules the workflow follows for threads and the units cascades hold.

  blocksWhatItIsOn(threadId: string): boolean {
    const open = this.open(threadId);
    return open == null || (open.parked == null && open.everChanged.length === 0 && this.frozenBy(threadId) == null);
  }

  /**
   * The cascade that keeps an open thread frozen: the thread's own cascade
   * has no change, parked or not, and that other cascade holds the unit
   * the thread is on. Null for a thread that is not frozen.
   */
  frozenBy(threadId: string): OpenCascade | null {
    const open = this.open(threadId);
    const unitId = open?.thread.unitId ?? null;
    if (open == null || open.parked != null || open.everChanged.length > 0 || unitId == null) return null;
    const holder = this.holdOfUnit(unitId)?.cascade ?? null;
    return holder == null || holder.thread.id === threadId ? null : holder;
  }

  /** The threads frozen now, by id, each with the cascade that keeps it frozen. */
  frozenNow(): Map<string, OpenCascade> {
    return new Map(
      this.allOpen().flatMap(({ thread }) => {
        const holder = this.frozenBy(thread.id);
        return holder == null ? [] : [[thread.id, holder] as const];
      }),
    );
  }

  holdingThread(unitId: string): string | null {
    return this.holdOfUnit(unitId)?.cascade.thread.id ?? null;
  }

  /**
   * For each unit a cascade holds that it did not change itself, the items
   * the cascade changed through which it holds the unit: those the unit
   * rests on, directly or through other items under the Hold; for a
   * coverage or an impact, those of the items it covers, and those that left
   * it without a signature that counts.
   */
  heldThrough(threadId: string): Map<string, string[]> {
    const hold = this.holdOf(threadId);
    const through = new Map<string, Set<string>>();
    if (hold == null) return new Map();
    const linkersOf = this.linkersOf();
    const changed = new Set(hold.cascade.unsigned.map(({ itemId }) => itemId));
    const everChanged = new Set(hold.cascade.changed.map(({ itemId }) => itemId));
    // Through every item the cascade changed: an unsigned change holds what rests on it, a signed one what it put out of date.
    for (const root of hold.cascade.changed.map(({ itemId }) => itemId)) {
      for (const itemId of reachedFrom([root], linkersOf, (linked) => linked === root || hold.items.has(linked))) {
        if (itemId !== root && !changed.has(itemId)) through.set(itemId, new Set([...(through.get(itemId) ?? []), root]));
      }
    }
    const roots = (itemId: string) => (changed.has(itemId) ? [itemId] : [...(through.get(itemId) ?? [])]);
    for (const [unitId, store] of hold.units) {
      if (parseUnitId(unitId).kind === "item") continue;
      through.set(unitId, new Set([...unitRestsOn(store, unitId).filter((itemId) => hold.items.has(itemId)).flatMap(roots), ...this.leftUnsignedThrough(store, unitId).filter((itemId) => everChanged.has(itemId))]));
    }
    return new Map([...through].map(([unitId, items]) => [unitId, [...items]]));
  }

  /** The items through which a coverage or an impact is left without a signature that counts; none for one whose signature counts. */
  leftUnsignedThrough(store: Store, unitId: string): readonly string[] {
    const address = parseUnitId(unitId);
    return address.kind === "item" ? [] : (store.leftUnsignedThrough(address.stage).get(unitId) ?? []);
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
    const unsigned = unsignedUnder(store, unitId, (itemId) => this.workStoreOf(itemId), signedFirst);
    if (unsigned.length === 0) return null;
    return unitText`${store.namedUnit(unitId)} can be signed once what it rests on is signed: ${namedUnits(unsigned.map((itemId) => store.namedLink(itemId)))}.`;
  }

  /**
   * Whether a Hold still holds a unit once the items of `signedFirst`, other
   * than the unit itself, are signed: an item its changes or what they put
   * out of date still reach, or one it changed or put out of date itself; a
   * coverage or an impact one of its changes left without a signature that
   * counts, or covering an item left unsigned and still held.
   */
  private heldOnceSigned(hold: Hold, store: Store, unitId: string, signedFirst: ReadonlySet<string>): boolean {
    const state = store.unitState(unitId);
    // Signing the item itself is not counted: until it is signed, a change of it, or one that put it out of date, still holds it.
    if (state?.kind === "item") {
      return hold.cascade.unsigned.some(({ itemId }) => itemId === unitId) || hold.cascade.changed.some(({ itemId }) => this.putOutOfDateBy(unitId, itemId)) || this.itemHeldAfter(hold, unitId, signedFirst);
    }
    const left = new Set(this.leftUnsignedThrough(store, unitId));
    if (hold.cascade.changed.some(({ itemId }) => left.has(itemId))) return true;
    return unitRestsOn(store, unitId).some((itemId) => {
      if (signedFirst.has(itemId)) return false;
      const holder = this.holdOfUnit(itemId);
      return holder != null && (holder !== hold || this.itemHeldAfter(hold, itemId, signedFirst));
    });
  }

  /** Whether a Hold still holds an item once the items of `signedFirst` are signed: it, or an item under the Hold that it rests on, directly or through others there, is one the Hold starts from and not signed first. */
  private itemHeldAfter(hold: Hold, itemId: string, signedFirst: ReadonlySet<string>): boolean {
    const linksOf = (id: string): readonly string[] => {
      const store = this.workStoreOf(id);
      const located = store?.locate(id);
      return store == null || located == null ? [] : store.restingLinks(located.item);
    };
    const startsFrom = this.startsFrom(hold.cascade.thread.id);
    return reachedFrom([itemId], linksOf, (id) => hold.items.has(id)).some((id) => startsFrom.has(id) && !signedFirst.has(id));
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
  versionSigned(itemId: string): boolean {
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
