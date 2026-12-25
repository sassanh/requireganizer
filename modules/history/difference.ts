import { exactRecord, InvalidJsonError, isRecord, readFlag, readText } from "lib/json";
import { createProjectStore, PRODUCT_LEVEL_ID, type ProjectStore, scopeDisplayName, workflowOf } from "modules";
import { type Address, type ContentPieces, isAddress, type PieceStore, serializeCompact, type StageContent, type StoredItem } from "storage";
import type { Store } from "store";
import {
  coverageUnitId,
  hasLeft,
  impactUnitId,
  type ItemVersion,
  parseUnitId,
  REMOVED_ITEM,
  revisionOf,
  shownItemOrder,
  type Thread,
  threadPlace,
  type UnitState,
  versionIn,
} from "workflow";

import { inPageOrder, type ScopeRank, type UnitPlace } from "./focus";

/** The product level, by `PRODUCT_LEVEL_ID`, or a module of a state as its pieces name it: its id, the name people read it by, none while the state has no modules, and the addresses of its pieces. */
export type ScopePieces = ContentPieces & { id: string; name: string | null };

/** What bringing an earlier state back would do to one item, coverage or impact. */
export type UnitChange =
  | { change: "add" }
  | {
      change: "change";
      /** What differs: its content, its signatures, its threads. */
      content: boolean;
      signature: boolean;
      threads: boolean;
      /** For an item in another scope: the scope it is in there and now, each by the id its project gives it. */
      scope: { then: string; now: string } | null;
      /** For an item in another place in its register: its code there and now. */
      place: { then: string; now: string } | null;
      /** For an item whose content differs, its version now, to show how the earlier one differs. */
      versionNow: ItemVersion | null;
    }
  | {
      change: "remove";
      /** Its text now, which the earlier state lacks. */
      textNow: string;
      /** The item of both states that comes before it now; null at the start of its register. */
      after: string | null;
    };

/**
 * One item that bringing an earlier state back would add or remove, or one
 * item, coverage or impact it would change, by what each state stores of it:
 * a coverage's or impact's signature and threads, never its coming or going
 * with the items it is on. Named by its module or the product level, its
 * register and its label, as the project shows it now: an item by its name
 * where its kind gives its items names, else by its code, after its kind's
 * mark where it has one; "a removed item" for one it no longer holds.
 */
export type UnitDifference = UnitChange & {
  /** The module's id, or `PRODUCT_LEVEL_ID` for the product level. */
  scopeId: string;
  /** The name people read the module or the product level by; null while the project has no modules. */
  module: string | null;
  register: string;
  unitId: string;
  unitKind: UnitState["kind"];
  itemKind: string | null;
  label: string;
};

/**
 * A thread on a removed unit or on a register itself whose messages or
 * resolution bringing an earlier state back would change: the messages only
 * one of the two holds.
 */
export interface ThreadDifference {
  scopeId: string;
  /** As a unit difference names it. */
  module: string | null;
  register: string;
  threadId: string;
  /** Where it shows: the unit it was on, or its own place for a thread on the register itself. */
  unitId: string;
  /** The name its unit had when it was removed, or that it is on the register. */
  label: string;
  /** What its unit said when it was removed; empty for a thread on the register itself. */
  text: string;
  /** The texts of its messages only the earlier state holds, which bringing it back would add. */
  messagesAdded: string[];
  /** The texts of its messages only the project now holds, which bringing the earlier state back would remove. */
  messagesRemoved: string[];
  resolutionDiffers: boolean;
  /** Whether the earlier state lacks the thread, which bringing it back would remove. */
  onlyNow: boolean;
}

/**
 * What bringing an earlier state back would do to one of the project's
 * modules: add or remove it, archive it or bring it back from the archive,
 * or rename it.
 */
export type ModuleChange = "add" | "remove" | "archive" | "bring back" | "rename";

export interface ModuleDifference {
  scopeId: string;
  change: ModuleChange;
  /** Its name in the project now, or in the earlier state for a module only it holds. */
  nameNow: string;
  /** Its name in the earlier state, or in the project now for a module only it holds. */
  nameThen: string;
}

/**
 * How an earlier state differs from the project now: its modules, whether
 * it has modules turned on, then unit by unit and thread by thread on
 * removed units and on registers themselves, in the order the product
 * level, the modules and their registers show them. `modulesEnabled` is the earlier state's, when it
 * differs.
 */
export interface StateDifference {
  same: boolean;
  modulesEnabled: boolean | null;
  modules: ModuleDifference[];
  units: UnitDifference[];
  threads: ThreadDifference[];
}

/**
 * A `UnitDifference` as a step keeps it: what the states' pieces hold is
 * named by the piece's address, and the label and texts are not kept, since
 * they read as the project names its items now.
 */
export type StoredUnitDifference = (
  | { change: "add" }
  | {
      change: "change";
      content: boolean;
      signature: boolean;
      threads: boolean;
      scope: { then: string; now: string } | null;
      place: { then: string; now: string } | null;
      /** For an item whose content differs, the piece of the item as it is now. */
      itemNow: Address | null;
    }
  | {
      change: "remove";
      /** The piece of the item as it is now. */
      itemNow: Address;
      after: string | null;
    }
) & {
  scopeId: string;
  register: string;
  unitId: string;
  unitKind: UnitState["kind"];
  itemKind: string | null;
};

/** A `ThreadDifference` as a step keeps it, naming the thread's pieces. */
export interface StoredThreadDifference {
  scopeId: string;
  register: string;
  threadId: string;
  /** The thread's piece in the earlier state; null when that state lacks it. */
  earlier: Address | null;
  /** The thread's piece in the project now; null when it lacks it. */
  now: Address | null;
  /** The places among the earlier thread's messages of those only it holds. */
  messagesAdded: number[];
  /** The places among the thread's messages now of those only it holds. */
  messagesRemoved: number[];
  resolutionDiffers: boolean;
}

/** A `ModuleDifference` as a step keeps it: the names are read from the modules' pieces. */
export interface StoredModuleDifference {
  scopeId: string;
  change: ModuleChange;
}


/** A `StateDifference` as a step keeps it. */
export interface StoredDifference {
  modulesEnabled: boolean | null;
  modules: StoredModuleDifference[];
  units: StoredUnitDifference[];
  threads: StoredThreadDifference[];
}

/**
 * What going from one state of the project to another changes of what each
 * holds: its modules, each unit but for threads on it, and each thread whose
 * messages, resolution or anything else kept with it differs, but for the
 * name it keeps of a unit that left, which goes with the unit.
 */
export interface StateChanges extends Omit<StoredDifference, "threads"> {
  threads: { scopeId: string; threadId: string }[];
}

/** Of what `changes` names, what `other` names too. */
export function changesInBoth(changes: StateChanges, other: StateChanges): StateChanges {
  const units = new Set(other.units.map(({ unitId }) => unitId));
  const threads = new Set(other.threads.map(({ threadId }) => threadId));
  const modules = new Set(other.modules.map(({ scopeId }) => scopeId));
  return {
    modulesEnabled: other.modulesEnabled == null ? null : changes.modulesEnabled,
    modules: changes.modules.filter(({ scopeId }) => modules.has(scopeId)),
    units: changes.units.filter(({ unitId }) => units.has(unitId)),
    threads: changes.threads.filter(({ threadId }) => threads.has(threadId)),
  };
}

/** Whether a move changes nothing, going by what `changes` names. */
export function changesNothing({ modulesEnabled, modules, units, threads }: StateChanges): boolean {
  return modulesEnabled == null && modules.length === 0 && units.length === 0 && threads.length === 0;
}

function textOrNull(value: unknown, label: string): string | null {
  return value === null ? null : readText(value, label);
}

const UNIT_KINDS: readonly UnitState["kind"][] = ["item", "coverage", "impact"];

function address(value: unknown, label: string): Address {
  if (isAddress(value)) return value;
  throw new InvalidJsonError(`${label} must be a piece's address.`);
}

function addressOrNull(value: unknown, label: string): Address | null {
  return value === null ? null : address(value, label);
}

function places(value: unknown, label: string): number[] {
  if (!Array.isArray(value) || !value.every((entry) => Number.isInteger(entry) && entry >= 0)) {
    throw new InvalidJsonError(`${label} must be a list of places.`);
  }
  return value;
}

function parseUnitDifference(value: unknown, label: string): StoredUnitDifference {
  const shared = ["scopeId", "register", "unitId", "unitKind", "itemKind"];
  if (!isRecord(value)) throw new InvalidJsonError(`${label} must be an object.`);
  const keys = value.change === "add" ? [] : value.change === "change" ? ["content", "signature", "threads", "scope", "place", "itemNow"] : value.change === "remove" ? ["itemNow", "after"] : null;
  if (keys == null) throw new InvalidJsonError(`${label} must be an add, a change or a remove.`);
  const fields = exactRecord(value, label, ["change", ...shared, ...keys]);
  if (!UNIT_KINDS.includes(fields.unitKind as UnitState["kind"])) throw new InvalidJsonError(`${label} unitKind must be item, coverage or impact.`);
  const base = {
    scopeId: readText(fields.scopeId, `${label} scopeId`),
    register: readText(fields.register, `${label} register`),
    unitId: readText(fields.unitId, `${label} unitId`),
    unitKind: fields.unitKind as UnitState["kind"],
    itemKind: textOrNull(fields.itemKind, `${label} itemKind`),
  };
  switch (fields.change) {
    case "add":
      return { ...base, change: "add" };
    case "remove":
      return { ...base, change: "remove", itemNow: address(fields.itemNow, `${label} itemNow`), after: textOrNull(fields.after, `${label} after`) };
    default:
      return {
        ...base,
        change: "change",
        content: readFlag(fields.content, `${label} content`),
        signature: readFlag(fields.signature, `${label} signature`),
        threads: readFlag(fields.threads, `${label} threads`),
        scope: thenAndNow(fields.scope, `${label} scope`),
        place: thenAndNow(fields.place, `${label} place`),
        itemNow: addressOrNull(fields.itemNow, `${label} itemNow`),
      };
  }
}

/** A pair a stored difference keeps of what something was there and is now, read; null for none. */
function thenAndNow(value: unknown, label: string): { then: string; now: string } | null {
  if (value === null) return null;
  const pair = exactRecord(value, label, ["then", "now"]);
  return { then: readText(pair.then, `${label} then`), now: readText(pair.now, `${label} now`) };
}

function parseThreadDifference(value: unknown, label: string): StoredThreadDifference {
  const fields = exactRecord(value, label, ["scopeId", "register", "threadId", "earlier", "now", "messagesAdded", "messagesRemoved", "resolutionDiffers"]);
  const earlier = addressOrNull(fields.earlier, `${label} earlier`);
  const now = addressOrNull(fields.now, `${label} now`);
  if (earlier == null && now == null) throw new InvalidJsonError(`${label} must name the thread's piece in one of its states.`);
  return {
    scopeId: readText(fields.scopeId, `${label} scopeId`),
    register: readText(fields.register, `${label} register`),
    threadId: readText(fields.threadId, `${label} threadId`),
    earlier,
    now,
    messagesAdded: places(fields.messagesAdded, `${label} messagesAdded`),
    messagesRemoved: places(fields.messagesRemoved, `${label} messagesRemoved`),
    resolutionDiffers: readFlag(fields.resolutionDiffers, `${label} resolutionDiffers`),
  };
}

const MODULE_CHANGES: readonly ModuleChange[] = ["add", "remove", "archive", "bring back", "rename"];

function parseModuleDifference(value: unknown, label: string): StoredModuleDifference {
  const fields = exactRecord(value, label, ["scopeId", "change"]);
  if (!MODULE_CHANGES.includes(fields.change as ModuleChange)) throw new InvalidJsonError(`${label} change must be one of ${MODULE_CHANGES.join(", ")}.`);
  return { scopeId: readText(fields.scopeId, `${label} scopeId`), change: fields.change as ModuleChange };
}


/** A difference as a step keeps it, read; throws what is wrong with it, naming `label`. */
export function parseStoredDifference(value: unknown, label: string): StoredDifference {
  const fields = exactRecord(value, label, ["modulesEnabled", "modules", "units", "threads"]);
  if (fields.modulesEnabled !== null && typeof fields.modulesEnabled !== "boolean") throw new InvalidJsonError(`${label} modulesEnabled must be true, false or null.`);
  for (const key of ["modules", "units", "threads"]) {
    if (!Array.isArray(fields[key])) throw new InvalidJsonError(`${label} ${key} must be a list.`);
  }
  return {
    modulesEnabled: fields.modulesEnabled,
    modules: (fields.modules as unknown[]).map((module, index) => parseModuleDifference(module, `${label} module ${index + 1}`)),
    units: (fields.units as unknown[]).map((unit, index) => parseUnitDifference(unit, `${label} unit ${index + 1}`)),
    threads: (fields.threads as unknown[]).map((thread, index) => parseThreadDifference(thread, `${label} thread ${index + 1}`)),
  };
}

/** The value kept under a key, made when missing; the least recently used gives way past `limit`. */
function kept<Value>(values: Map<string, Value>, key: string, limit: number, make: () => Value): Value {
  let value = values.get(key);
  if (value == null) {
    value = make();
    if (values.size >= limit) values.delete(values.keys().next().value!);
  } else {
    values.delete(key);
  }
  values.set(key, value);
  return value;
}

/** The registers and modules whose pieces a comparer keeps read at most, across the states it compares. */
const KEPT_READS = 2_000;

/** The states no session shows whose models are kept at most, for the registers of one state read one after another. */
const KEPT_STATES = 4;

/** The model of the product level or of a module a session shows, when it holds the version given; null for one it does not show. */
export type LiveStoreOf = (scope: ScopePieces) => Store | null;

/** The model of the product level, by `PRODUCT_LEVEL_ID`, or of a module of the project now; null for a module it no longer holds. */
export type ModelNowOf = (scopeId: string) => Store | null;

/** One item of a register's piece, read, with its piece's address. */
interface ItemRead {
  id: string;
  address: Address;
  item: StoredItem;
}

/** A register's piece, read: its items in the order the register holds them and in the order the page shows them, and the signatures on its coverages and impacts. */
interface RegisterRead {
  held: ItemRead[];
  shown: ItemRead[];
  coverages: Record<string, unknown>;
  impacts: Record<string, unknown>;
}

const NO_REGISTER: RegisterRead = { held: [], shown: [], coverages: {}, impacts: {} };

/** A thread of a module version, read, with its piece's address. */
interface ThreadRead {
  address: Address;
  thread: Thread;
}

/**
 * The threads of a version of the product level or of a module, read: those
 * on units by unit, in the order it holds them, and those on removed units or on a register itself
 * by thread.
 */
interface ThreadsRead {
  byUnit: Map<string, ThreadRead[]>;
  removed: Map<string, ThreadRead>;
  /** The addresses of each register's threads, joined, by register. */
  registers: Map<string, string>;
}

/** What a comparison reads of an item as its content and as its signature: what differs for it to change. */
function contentOf(item: StoredItem): string {
  return serializeCompact({ kind: item.kind, content: item.content, references: item.references, dependencies: item.dependencies, removed: item.removed });
}

function signatureOf(item: StoredItem): string {
  return serializeCompact(item.signature);
}

function addressesOf(threads: readonly ThreadRead[] | undefined): string {
  return (threads ?? []).map(({ address }) => address).join(" ");
}

/**
 * The ids of `then`, with each id only `now` holds placed after the id both
 * hold that it follows in `now`, and after any placed there before it; each
 * with that id, null at the start.
 */
function placed(then: readonly string[], now: readonly string[]): { id: string; after: string | null }[] {
  const inThen = new Set(then);
  const order: { id: string; after: string | null }[] = then.map((id) => ({ id, after: null }));
  let previous: string | null = null;
  for (const id of now) {
    if (inThen.has(id)) {
      previous = id;
      continue;
    }
    const after = previous;
    const index = after == null ? -1 : order.findIndex((entry) => entry.id === after);
    let at = index + 1;
    while (at < order.length && !inThen.has(order[at]!.id) && order[at]!.after === after) at += 1;
    order.splice(at, 0, { id, after });
  }
  return order;
}

/**
 * Compares states of the project kept as pieces by what each stores, with
 * no model: a module or a register held at one address in both states is the
 * same and is not read, and what a register's piece or a module's threads hold
 * is read once and kept by its address. Undo and redo also read, from the
 * models that derive units, which units a register shows, to place the focus.
 */
export class StateComparer {
  private readonly states = new Map<Address, ProjectStore>();
  private readonly scopes = new Map<Address, ScopePieces[]>();
  private readonly registers = new Map<string, RegisterRead>();
  private readonly threads = new Map<Address, ThreadsRead>();
  private readonly places = new Map<Address, Map<string, number>>();
  private readonly shown = new Map<string, string[]>();

  constructor(private readonly pieces: PieceStore) {}

  /** The product level and the modules the page shows of the state at an address, archived ones left out, in the state's order. */
  private scopesAt(address: Address): ScopePieces[] {
    return kept(this.scopes, address, KEPT_READS, () => {
      const modules = this.pieces.modulesAt(address);
      const project = { modulesEnabled: this.pieces.modulesEnabledAt(address), modules };
      return [
        { ...this.pieces.productLevelAt(address), id: PRODUCT_LEVEL_ID, name: scopeDisplayName(project, PRODUCT_LEVEL_ID) },
        ...modules.filter(({ archived }) => archived == null).map((module) => ({ ...module, name: scopeDisplayName(project, module.id) })),
      ];
    });
  }

  /**
   * The model of the product level or of a module in the state at an
   * address: the one a session shows, or one of a project store read from
   * the state's pieces.
   */
  private storeIn(state: Address, scope: ScopePieces, live: LiveStoreOf): Store {
    const shown = live(scope);
    if (shown != null) return shown;
    return kept(this.states, state, KEPT_STATES, () => createProjectStore(this.pieces.stateAt(state), [])).scopeWithId(scope.id)!;
  }

  /**
   * A register of a version of the product level or of a module, read from
   * its piece, with the items in it, none that left it; an empty one for one
   * the state lacks, or a register it holds none of.
   */
  private registerOf(scope: ScopePieces | null, register: string): RegisterRead {
    const address = scope?.registers[register];
    if (scope == null || address == null) return NO_REGISTER;
    const workflow = workflowOf(scope.id);
    return kept(this.registers, `${scope.id} ${address} ${register}`, KEPT_READS, () => {
      const read = this.pieces.registerAt(address);
      const held = read.items.flatMap((itemAddress) => {
        const item = this.pieces.itemAt(itemAddress);
        return hasLeft(item, revisionOf(versionIn(scope.id, item))) ? [] : [{ id: item.id, address: itemAddress, item }];
      });
      const shown = shownItemOrder(workflow.register(register).kinds, held.map(({ item }) => item)).map((item) => held.find(({ id }) => id === item.id)!);
      const stage = workflow.storedAsStage<typeof read, typeof read & Pick<StageContent, "coverages" | "impacts">>(register, read) ? read : null;
      return { held, shown, coverages: stage?.coverages ?? {}, impacts: stage?.impacts ?? {} };
    });
  }

  private threadsOf(module: ScopePieces | null): ThreadsRead {
    if (module == null) return { byUnit: new Map(), removed: new Map(), registers: new Map() };
    return kept(this.threads, module.address, KEPT_READS, () => {
      const read: ThreadsRead = { byUnit: new Map(), removed: new Map(), registers: new Map() };
      const places = this.placesOf(module);
      for (const address of module.threads) {
        const thread = this.pieces.threadAt(address);
        // A thread whose removed unit it keeps, or on an item no register of this version holds, is on a removed unit.
        const unitId = thread.removedUnit == null ? thread.unitId : null;
        if (unitId != null && (parseUnitId(unitId).kind !== "item" || places.has(unitId))) read.byUnit.set(unitId, [...(read.byUnit.get(unitId) ?? []), { address, thread }]);
        else read.removed.set(thread.id, { address, thread });
        read.registers.set(thread.register, `${read.registers.get(thread.register) ?? ""} ${address}`);
      }
      return read;
    });
  }

  /** Each item's place among the items of a version of the product level or of a module: by register, then as its register holds it. */
  private placesOf(scope: ScopePieces): Map<string, number> {
    return kept(this.places, scope.address, KEPT_READS, () => {
      const ids = workflowOf(scope.id).registerIds.flatMap((register) => this.registerOf(scope, register).held.map(({ id }) => id));
      return new Map(ids.map((id, place) => [id, place]));
    });
  }

  /** The registers of two versions of the product level or of a module whose stored content or threads differ. */
  private registersToCompare(from: ScopePieces | null, to: ScopePieces | null): string[] {
    const { registerIds } = workflowOf((from ?? to)!.id);
    if (from == null || to == null) return registerIds;
    const fromThreads = this.threadsOf(from).registers;
    const toThreads = this.threadsOf(to).registers;
    return registerIds.filter((register) => from.registers[register] !== to.registers[register] || fromThreads.get(register) !== toThreads.get(register));
  }

  /**
   * The registers that may differ between the states at two addresses, each
   * with its module or the product level in both: the product level's
   * first, then the modules' in the order `to` holds them, then those only
   * `from` holds.
   */
  private registerPairs(from: Address, to: Address): RegisterPair[] {
    if (from === to) return [];
    const fromModules = this.scopesAt(from);
    const toModules = this.scopesAt(to);
    const fromById = new Map(fromModules.map((module) => [module.id, module]));
    const ordered = [...toModules, ...fromModules.filter(({ id }) => !toModules.some((module) => module.id === id))];
    return ordered.flatMap((shown) => {
      const fromModule = fromById.get(shown.id) ?? null;
      const toModule = toModules.find(({ id }) => id === shown.id) ?? null;
      if (fromModule?.address === toModule?.address) return [];
      return this.registersToCompare(fromModule, toModule).map((register) => ({ scopeId: shown.id, register, fromModule, toModule }));
    });
  }

  /** What going from `now` to `then` adds, changes or removes in one register, items first, in the order `then` shows them, then coverages and impacts. */
  private registerDifference({ scopeId, register, fromModule: nowModule, toModule: thenModule }: RegisterPair): StoredUnitDifference[] {
    const now = this.registerOf(nowModule, register);
    const then = this.registerOf(thenModule, register);
    const threadsNow = this.threadsOf(nowModule).byUnit;
    const threadsThen = this.threadsOf(thenModule).byUnit;
    const threadsDiffer = (unitId: string) => addressesOf(threadsNow.get(unitId)) !== addressesOf(threadsThen.get(unitId));
    const nowById = new Map(now.shown.map((read) => [read.id, read]));
    const thenById = new Map(then.shown.map((read) => [read.id, read]));
    const sharedThen = then.shown.filter(({ id }) => nowById.has(id)).map(({ id }) => id);
    const sharedNow = now.shown.filter(({ id }) => thenById.has(id)).map(({ id }) => id);
    const workflow = workflowOf(scopeId);
    const codeIn = (registerRead: RegisterRead, read: ItemRead) => workflow.codeOf(read.item, registerRead.held.map(({ item }) => item));
    const items = placed(
      then.shown.map(({ id }) => id),
      now.shown.map(({ id }) => id),
    ).flatMap(({ id, after }): StoredUnitDifference[] => {
      const inNow = nowById.get(id);
      const inThen = thenById.get(id);
      const base = { scopeId, register, unitId: id, unitKind: "item" as const, itemKind: (inThen ?? inNow)!.item.kind };
      if (inNow == null) return [{ ...base, change: "add" }];
      if (inThen == null) return [{ ...base, change: "remove", itemNow: inNow.address, after }];
      const moved = sharedThen.indexOf(id) !== sharedNow.indexOf(id);
      const content = contentOf(inNow.item) !== contentOf(inThen.item);
      const signature = signatureOf(inNow.item) !== signatureOf(inThen.item);
      const threads = threadsDiffer(id);
      if (!moved && !content && !signature && !threads) return [];
      return [
        {
          ...base,
          change: "change",
          content,
          signature,
          threads,
          scope: null,
          place: moved ? { then: codeIn(then, inThen), now: codeIn(now, inNow) } : null,
          itemNow: content ? inNow.address : null,
        },
      ];
    });
    const placeOf = (itemId: string) =>
      (thenModule == null ? undefined : this.placesOf(thenModule).get(itemId)) ?? (nowModule == null ? undefined : this.placesOf(nowModule).get(itemId)) ?? Number.POSITIVE_INFINITY;
    const signed = (kind: "coverage" | "impact", unitIdOf: (register: string, itemId: string) => string): StoredUnitDifference[] => {
      const signatures = (read: RegisterRead) => (kind === "coverage" ? read.coverages : read.impacts);
      const onThreads = [...threadsNow.keys(), ...threadsThen.keys()].flatMap((unitId) => {
        const address = parseUnitId(unitId);
        return address.kind === kind && address.stage === register ? [address.itemId] : [];
      });
      const itemIds = [...new Set([...Object.keys(signatures(now)), ...Object.keys(signatures(then)), ...onThreads])];
      return itemIds
        .sort((left, right) => placeOf(left) - placeOf(right) || left.localeCompare(right))
        .flatMap((itemId): StoredUnitDifference[] => {
          const unitId = unitIdOf(register, itemId);
          const signature = serializeCompact(signatures(now)[itemId] ?? null) !== serializeCompact(signatures(then)[itemId] ?? null);
          const threads = threadsDiffer(unitId);
          if (!signature && !threads) return [];
          return [{ scopeId, register, unitId, unitKind: kind, itemKind: null, change: "change", content: false, signature, threads, scope: null, place: null, itemNow: null }];
        });
    };
    return [...items, ...signed("coverage", coverageUnitId), ...signed("impact", impactUnitId)];
  }

  /** The threads on removed units or on the register itself of one register whose messages or resolution differ between `now` and `then`. */
  private threadDifferences({ scopeId, register, fromModule: nowModule, toModule: thenModule }: RegisterPair): StoredThreadDifference[] {
    const now = this.threadsOf(nowModule).removed;
    const then = this.threadsOf(thenModule).removed;
    // A thread on an item either state holds is that item's.
    const holds = (unitId: string) => [nowModule, thenModule].some((module) => this.registerOf(module, register).held.some(({ id }) => id === unitId));
    return [...new Set([...then.keys(), ...now.keys()])].flatMap((threadId): StoredThreadDifference[] => {
      const inThen = then.get(threadId) ?? null;
      const inNow = now.get(threadId) ?? null;
      const shown = (inThen ?? inNow)!.thread;
      if (shown.register !== register || (shown.unitId != null && holds(shown.unitId))) return [];
      const messages = (read: ThreadRead | null) => read?.thread.messages.map((message) => serializeCompact(message)) ?? [];
      const only = (read: ThreadRead | null, other: ThreadRead | null) => {
        const others = messages(other);
        return messages(read).flatMap((message, index) => (others.includes(message) ? [] : [index]));
      };
      const messagesAdded = only(inThen, inNow);
      const messagesRemoved = only(inNow, inThen);
      const resolutionDiffers = serializeCompact(inThen?.thread.resolution ?? null) !== serializeCompact(inNow?.thread.resolution ?? null);
      if (messagesAdded.length === 0 && messagesRemoved.length === 0 && !resolutionDiffers) return [];
      return [{ scopeId, register, threadId, earlier: inThen?.address ?? null, now: inNow?.address ?? null, messagesAdded, messagesRemoved, resolutionDiffers }];
    });
  }

  /**
   * How the state at `there` differs from the one at `here`: what going
   * from `here` to `there` adds, changes or removes. Its names read as the
   * project names its items now, `now`; what a step changed is the same
   * comparison from its state before to its state after.
   */
  difference(here: Address, there: Address, now: ModelNowOf): StateDifference {
    return this.described(here, there, this.stored(here, there), now);
  }

  /** `difference`, as a step keeps it. */
  stored(here: Address, there: Address): StoredDifference {
    const pairs = this.registerPairs(here, there);
    const enabledThen = this.pieces.modulesEnabledAt(there);
    return {
      modulesEnabled: here !== there && enabledThen !== this.pieces.modulesEnabledAt(here) ? enabledThen : null,
      modules: this.moduleDifferences(here, there),
      units: this.withMoves(here, there, pairs.flatMap((pair) => this.registerDifference(pair))),
      threads: pairs.flatMap((pair) => this.threadDifferences(pair)),
    };
  }

  /** What going from `here` to `there` changes. */
  changes(here: Address, there: Address): StateChanges {
    const { units, ...rest } = this.stored(here, there);
    return {
      ...rest,
      units: units.filter((unit) => unit.change !== "change" || unit.content || unit.signature || unit.scope != null || unit.place != null),
      threads: this.threadsChanged(here, there),
    };
  }

  /** The threads that differ, of the product level and the modules the page shows, each where it is at `there`, or at `here` for one `there` lacks; one that only went along with its item to another module does not differ. */
  private threadsChanged(here: Address, there: Address): StateChanges["threads"] {
    /** The threads of one state, by id, whose pieces the other does not have in the same module, each with its module and what it holds itself, which the register of one on a unit, its unit's, is not. */
    const only = (scopes: readonly ScopePieces[], others: readonly ScopePieces[]) =>
      new Map(
        scopes.flatMap(({ id: scopeId, address, threads }) => {
          const other = others.find(({ id }) => id === scopeId);
          if (other?.address === address) return [];
          const shared = new Set(other?.threads);
          return threads.filter((each) => !shared.has(each)).map((each) => {
            const thread = this.pieces.threadAt(each);
            return [thread.id, { scopeId, holds: serializeCompact({ ...thread, register: thread.unitId == null ? thread.register : null, removedUnit: null }) }] as const;
          });
        }),
      );
    const [now, then] = [this.scopesAt(here), this.scopesAt(there)];
    const [onlyNow, onlyThen] = [only(now, then), only(then, now)];
    return [...new Map([...onlyNow, ...onlyThen])].flatMap(([threadId, { scopeId }]) => (onlyNow.get(threadId)?.holds === onlyThen.get(threadId)?.holds ? [] : [{ scopeId, threadId }]));
  }

  /**
   * `units` with each item that is in one scope at `here` and in another at
   * `there`, which comparing register by register finds removed from one and
   * added to the other, as one change of it, where it is at `there`.
   */
  private withMoves(here: Address, there: Address, units: StoredUnitDifference[]): StoredUnitDifference[] {
    const removedHere = new Map(units.flatMap((unit) => (unit.change === "remove" && unit.unitKind === "item" ? [[unit.unitId, unit] as const] : [])));
    const moved = new Set(units.flatMap((unit) => (unit.change === "add" && removedHere.has(unit.unitId) ? [unit.unitId] : [])));
    if (moved.size === 0) return units;
    const scopeAt = (address: Address, scopeId: string) => this.scopesAt(address).find(({ id }) => id === scopeId)!;
    return units.flatMap((unit): StoredUnitDifference[] => {
      if (!moved.has(unit.unitId) || unit.change === "change") return [unit];
      if (unit.change === "remove") return [];
      const from = removedHere.get(unit.unitId)!;
      const scopeHere = scopeAt(here, from.scopeId);
      const scopeThere = scopeAt(there, unit.scopeId);
      const itemHere = this.pieces.itemAt(from.itemNow);
      const itemThere = this.registerOf(scopeThere, unit.register).held.find(({ id }) => id === unit.unitId)!.item;
      const content = contentOf(itemHere) !== contentOf(itemThere);
      return [
        {
          ...unit,
          change: "change",
          content,
          signature: signatureOf(itemHere) !== signatureOf(itemThere),
          threads: addressesOf(this.threadsOf(scopeHere).byUnit.get(unit.unitId)) !== addressesOf(this.threadsOf(scopeThere).byUnit.get(unit.unitId)),
          scope: { then: unit.scopeId, now: from.scopeId },
          place: null,
          itemNow: content ? from.itemNow : null,
        },
      ];
    });
  }

  /**
   * What going from `here` to `there` does to the project's modules, in the
   * order `there` holds them, then those only `here` holds.
   */
  private moduleDifferences(here: Address, there: Address): StoredModuleDifference[] {
    if (here === there) return [];
    const now = this.pieces.modulesAt(here);
    const then = this.pieces.modulesAt(there);
    const nowById = new Map(now.map((module) => [module.id, module]));
    const thenIds = new Set(then.map(({ id }) => id));
    const modules: StoredModuleDifference[] = [];
    for (const entry of [...then, ...now.filter(({ id }) => !thenIds.has(id))]) {
      const inNow = nowById.get(entry.id) ?? null;
      const inThen = thenIds.has(entry.id) ? entry : null;
      const scopeId = entry.id;
      if (inNow == null) modules.push({ scopeId, change: "add" });
      else if (inThen == null) modules.push({ scopeId, change: "remove" });
      else {
        if (inThen.archived != null && inNow.archived == null) modules.push({ scopeId, change: "archive" });
        if (inThen.archived == null && inNow.archived != null) modules.push({ scopeId, change: "bring back" });
        if (inThen.name !== inNow.name) modules.push({ scopeId, change: "rename" });
      }
    }
    return modules;
  }

  /**
   * A difference a step keeps, with what it names read from the pieces of
   * the states at `here` and `there`, and each unit and item text named as
   * `now`, the project now, names it: a unit it no longer holds is a
   * removed item.
   */
  described(here: Address, there: Address, stored: StoredDifference, now: ModelNowOf): StateDifference {
    const allThen = this.pieces.modulesAt(there);
    const allNow = this.pieces.modulesAt(here);
    const named = (scopeId: string) => {
      const inNow = allNow.find(({ id }) => id === scopeId);
      const inThen = allThen.find(({ id }) => id === scopeId);
      return { nameNow: (inNow ?? inThen)!.name, nameThen: (inThen ?? inNow)!.name };
    };
    const modules = stored.modules.map((module): ModuleDifference => ({ ...module, ...named(module.scopeId) }));
    const modulesThen = this.scopesAt(there);
    const modulesNow = this.scopesAt(here);
    // Named as the earlier state names it, or as the project does now for a module only it holds.
    const moduleName = (scopeId: string) => (modulesThen.find(({ id }) => id === scopeId) ?? modulesNow.find(({ id }) => id === scopeId))!.name;
    /** The model that names a module's units: the project's now, or, for a module it no longer holds, the one `here` holds. */
    const namer = (scopeId: string) => now(scopeId) ?? this.storeIn(here, modulesNow.find(({ id }) => id === scopeId)!, () => null);
    /** A unit as the page shows it now. */
    const labelOf = (unit: StoredUnitDifference): string => now(unit.scopeId)?.unitShownLabel(unit.unitId) ?? REMOVED_ITEM;
    const units = stored.units.map((unit): UnitDifference => {
      const named = { ...unit, module: moduleName(unit.scopeId), label: labelOf(unit) };
      switch (named.change) {
        case "add":
          return named;
        case "remove": {
          const { itemNow, ...change } = named;
          const item = this.pieces.itemAt(itemNow);
          return { ...change, textNow: namer(unit.scopeId).shownText(item.kind, item.content) };
        }
        case "change": {
          const { itemNow, ...change } = named;
          return { ...change, versionNow: itemNow == null ? null : versionIn(change.scope?.now ?? change.scopeId, this.pieces.itemAt(itemNow)) };
        }
      }
    });
    const threads = stored.threads.map((thread): ThreadDifference => {
      const earlier = thread.earlier == null ? null : this.pieces.threadAt(thread.earlier);
      const current = thread.now == null ? null : this.pieces.threadAt(thread.now);
      const shown = (earlier ?? current)!;
      const texts = (of: Thread | null, places: readonly number[]) => places.map((place) => of!.messages[place]!.text);
      return {
        scopeId: thread.scopeId,
        module: moduleName(thread.scopeId),
        register: thread.register,
        threadId: thread.threadId,
        unitId: threadPlace(shown),
        label: shown.unitId == null ? "Thread on the register" : (shown.removedUnit?.name ?? REMOVED_ITEM),
        text: shown.unitId == null ? "" : (shown.removedUnit?.text ?? namer(thread.scopeId).removedItemText(parseUnitId(shown.unitId).itemId) ?? REMOVED_ITEM),
        messagesAdded: texts(earlier, thread.messagesAdded),
        messagesRemoved: texts(current, thread.messagesRemoved),
        resolutionDiffers: thread.resolutionDiffers,
        onlyNow: earlier == null,
      };
    });
    return { same: this.pieces.sameButImport(here, there), modulesEnabled: stored.modulesEnabled, modules, units, threads };
  }

  /** The units a register of the product level or of a module shows in the state at an address, in order, read once. */
  private shownOf(state: Address, module: ScopePieces, register: string, live: LiveStoreOf): string[] {
    return kept(this.shown, `${state} ${module.id} ${register}`, KEPT_READS, () =>
      this.storeIn(state, module, live).unitsInShownOrder(register).map(({ unitId }) => unitId),
    );
  }

  /**
   * Read what a move from `from` to `to` needs of `from`, while `live`
   * still shows `from`, so that it is not read again from pieces once
   * `live` shows `to`.
   */
  prepare(from: Address, to: Address, live: LiveStoreOf): void {
    for (const { register, fromModule } of this.registerPairs(from, to)) {
      if (fromModule != null) this.shownOf(from, fromModule, register, live);
    }
  }

  /** The units a register of the product level or of a module shows in the state at an address, in order; null when that state shows no such module or register. */
  shownUnits(address: Address, scopeId: string, register: string, live: LiveStoreOf): string[] | null {
    const pieces = this.scopesAt(address).find(({ id }) => id === scopeId);
    if (pieces == null || !workflowOf(scopeId).isRegister(register)) return null;
    return this.shownOf(address, pieces, register, live);
  }

  /**
   * The units a change from the state at `before` to the one at `after` was
   * made on: those it added, removed or changed, in the order the product
   * level, the modules, as `rankOf` orders them, and their registers of
   * `after` show them.
   */
  unitsChanged(before: Address, after: Address, rankOf: ScopeRank): UnitPlace[] {
    const changed = this.registerPairs(before, after).flatMap((pair) =>
      this.registerDifference(pair).map(({ scopeId, register, unitId }, position) => ({ scopeId, register, unitId, position })),
    );
    return inPageOrder(changed, rankOf, ({ position }) => position).map(({ scopeId, register, unitId }) => ({ scopeId, register, unitId }));
  }
}

/** A register whose units may differ between two states, with its module or the product level in each; null where a state lacks the module. */
interface RegisterPair {
  scopeId: string;
  register: string;
  fromModule: ScopePieces | null;
  toModule: ScopePieces | null;
}
