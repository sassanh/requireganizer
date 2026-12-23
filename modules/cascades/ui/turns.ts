import { computed, type IComputedValue } from "mobx";

import type { Store } from "store";
import { unitRestsOn } from "workflow";

import { unitSigned } from "../holds";
import type { ThreadPlace } from "../record";
import { type NamedThread, registerKey } from "../view";
import type { CascadesPageValue } from "./context";

/** One stage where a thread's cascade holds units for the spec owner to sign. */
interface StageTurn {
  scopeId: string;
  register: string;
  /** The drafted items held there not signed yet, the coverages held there not signed yet, and the impacts there not signed yet, on an item the cascade changed or holds, that a draft of the cascade in the stage rests on. */
  toSign: string[];
}

/** A stage of a module or of the product level, by the module's or the product level's id. */
export interface FrontStage {
  scopeId: string;
  register: string;
}

/** Where the spec owner and the agents have work in the open cascades: each open thread whose cascade holds units for the spec owner to sign, by thread id; and, by `registerKey`, the front of the cascades in each module or the product level, as `frontStages` reads it for every open cascade together. */
export interface OwnerTurns {
  threads: ReadonlySet<string>;
  front: ReadonlySet<string>;
}

/** The module or the product level holding a unit, and its register; null for a unit none holds. */
function unitPlace(cascades: CascadesPageValue, unitId: string): { scopeId: string; store: Store; register: string } | null {
  for (const { id } of cascades.scopes) {
    const store = cascades.scopeStore(id);
    const register = store?.unitState(unitId)?.register;
    if (store != null && register != null) return { scopeId: id, store, register };
  }
  return null;
}

/**
 * What the spec owner is to sign in each stage of the cascades `keeps`
 * takes, by thread id, then by `registerKey`, from the units the cascades
 * hold and their states. A stage with nothing to sign is left out.
 */
function workOutTurns(cascades: CascadesPageValue, keeps: (holder: NamedThread) => boolean): Map<string, Map<string, StageTurn>> {
  const turns = new Map<string, Map<string, StageTurn>>();
  const turnOf = (threadId: string, scopeId: string, register: string): StageTurn => {
    const stages = turns.get(threadId) ?? new Map<string, StageTurn>();
    turns.set(threadId, stages);
    const key = registerKey(scopeId, register);
    const turn = stages.get(key) ?? { scopeId, register, toSign: [] };
    stages.set(key, turn);
    return turn;
  };
  // The items each cascade's drafts rest on, by thread id and stage, which say which of its impacts a draft answers.
  const draftsRestOn = new Map<string, Set<string>>();
  const impacts: { holder: NamedThread; scopeId: string; register: string; unitId: string; itemId: string }[] = [];
  for (const [unitId, holder] of Object.entries(cascades.view.holds)) {
    if (!keeps(holder)) continue;
    const where = unitPlace(cascades, unitId);
    if (where == null || !where.store.workflow.isStage(where.register)) continue;
    const state = where.store.unitState(unitId);
    if (state == null || state.signatureCounts) continue;
    switch (state.kind) {
      case "item": {
        turnOf(holder.threadId, where.scopeId, where.register).toSign.push(unitId);
        const key = `${holder.threadId} ${registerKey(where.scopeId, where.register)}`;
        const restsOn = draftsRestOn.get(key) ?? new Set<string>();
        for (const linked of Object.keys(state.currentBasis)) restsOn.add(linked);
        draftsRestOn.set(key, restsOn);
        break;
      }
      case "coverage":
        turnOf(holder.threadId, where.scopeId, where.register).toSign.push(unitId);
        break;
      case "impact":
        impacts.push({ holder, scopeId: where.scopeId, register: where.register, unitId, itemId: state.itemId });
        break;
    }
  }
  // An impact on an item the cascade changed is its own too once that change is signed and its Hold no longer holds the impact.
  const impactsTaken = new Set(impacts.map(({ unitId }) => unitId));
  const changedBy = new Map<string, NamedThread>();
  for (const { holder, changed } of openCascades(cascades, keeps).values()) for (const itemId of changed) if (!changedBy.has(itemId)) changedBy.set(itemId, holder);
  if (changedBy.size > 0) {
    for (const { id: scopeId } of cascades.scopes) {
      const store = cascades.scopeStore(scopeId);
      if (store == null) continue;
      for (const register of store.workflow.registerIds) {
        if (!store.workflow.isStage(register)) continue;
        for (const state of store.impactStates(register)) {
          const holder = changedBy.get(state.itemId);
          if (holder == null || state.signatureCounts || impactsTaken.has(state.unitId)) continue;
          impactsTaken.add(state.unitId);
          impacts.push({ holder, scopeId, register, unitId: state.unitId, itemId: state.itemId });
        }
      }
    }
  }
  for (const { holder, scopeId, register, unitId, itemId } of impacts) {
    if (draftsRestOn.get(`${holder.threadId} ${registerKey(scopeId, register)}`)?.has(itemId) === true) turnOf(holder.threadId, scopeId, register).toSign.push(unitId);
  }
  return turns;
}

/** The open threads that are not parked whose cascades `keeps` takes, by thread id, with the items each cascade changed now. */
function openCascades(cascades: CascadesPageValue, keeps: (holder: NamedThread) => boolean): Map<string, { holder: NamedThread; changed: readonly string[] }> {
  const open = new Map<string, { holder: NamedThread; changed: readonly string[] }>();
  for (const cascade of cascades.view.cascades) {
    const holder = { scopeId: cascade.scopeId, threadId: cascade.threadId, label: "" };
    const isOpen = cascades.scopeStore(cascade.scopeId)?.threads.some(({ id, resolution }) => id === cascade.threadId && resolution == null) === true;
    if (isOpen && cascade.parked == null && keeps(holder)) open.set(cascade.threadId, { holder, changed: cascade.changed });
  }
  return open;
}

/** Whether a unit is unsettled: an item with something new to sign, a draft or one out of date, or a coverage or an impact whose signature does not count. */
function unsettled(store: Store, unitId: string): boolean {
  const state = store.unitState(unitId);
  if (state == null) return false;
  return state.kind === "item" ? state.signsAs != null : !state.signatureCounts;
}

/**
 * The stages, by `registerKey`, where the cascades `keeps` takes have their
 * front: each stage holding a unit of a cascade that is unsettled and
 * whose every item it rests on is signed, whatever else keeps the stage
 * closed, so that the work there, to sign or to write, can be done next.
 * A cascade's units are those its Hold holds, and the coverages and
 * impacts on the items it changed, which its Hold no longer holds once
 * their change is signed.
 */
function workOutFront(cascades: CascadesPageValue, keeps: (holder: NamedThread) => boolean): Set<string> {
  const front = new Set<string>();
  const consider = (scopeId: string, store: Store, register: string, unitId: string) => {
    const key = registerKey(scopeId, register);
    if (front.has(key) || !store.workflow.isStage(register) || !unsettled(store, unitId)) return;
    const restsOnSigned = unitRestsOn(store, unitId).every((itemId) => {
      const holder = unitPlace(cascades, itemId)?.store;
      return holder == null || unitSigned(holder, itemId);
    });
    if (restsOnSigned) front.add(key);
  };
  for (const [unitId, holder] of Object.entries(cascades.view.holds)) {
    if (!keeps(holder)) continue;
    const where = unitPlace(cascades, unitId);
    if (where != null) consider(where.scopeId, where.store, where.register, unitId);
  }
  const changed = new Set([...openCascades(cascades, keeps).values()].flatMap(({ changed: items }) => items));
  if (changed.size === 0) return front;
  for (const { id: scopeId } of cascades.scopes) {
    const store = cascades.scopeStore(scopeId);
    if (store == null) continue;
    for (const register of store.workflow.registerIds) {
      if (!store.workflow.isStage(register)) continue;
      for (const state of [...store.coverageStates(register), ...store.impactStates(register)]) if (changed.has(state.itemId)) consider(scopeId, store, register, state.unitId);
    }
  }
  return front;
}

/** For each module or the product level, in the order the page lists them, the earliest of the stages of `stages`, by `registerKey`. */
function earliestIn(cascades: CascadesPageValue, stages: ReadonlySet<string>): FrontStage[] {
  return cascades.scopes.flatMap(({ id: scopeId }) => {
    const store = cascades.scopeStore(scopeId);
    const register = store?.workflow.registerIds.find((each) => stages.has(registerKey(scopeId, each)));
    return register == null ? [] : [{ scopeId, register }];
  });
}

function workOutOwnerTurns(cascades: CascadesPageValue): OwnerTurns {
  const threads = new Set<string>();
  for (const [threadId, byStage] of workOutTurns(cascades, () => true)) {
    if ([...byStage.values()].some((turn) => turn.toSign.length > 0)) threads.add(threadId);
  }
  const front = earliestIn(cascades, workOutFront(cascades, () => true)).map(({ scopeId, register }) => registerKey(scopeId, register));
  return { threads, front: new Set(front) };
}

const ownerTurnsOf = new WeakMap<CascadesPageValue, IComputedValue<OwnerTurns>>();

/**
 * Where the spec owner and the agents have work in the open cascades, read
 * only from what the page already holds: the units cascades hold and their
 * states. Worked out once for each view of the host's and each change of a
 * unit's state, and shared by every thread's chip and stage's dot that
 * reads it.
 */
export function ownerTurns(cascades: CascadesPageValue): OwnerTurns {
  let value = ownerTurnsOf.get(cascades);
  if (value == null) {
    value = computed(() => workOutOwnerTurns(cascades));
    ownerTurnsOf.set(cascades, value);
  }
  return value.get();
}

/**
 * The front of the cascade of the thread at `place`: for each module or the
 * product level, in the order the page lists them, the earliest of its
 * stages holding a unit of the cascade that is unsettled, a draft or an
 * item out of date to sign or write, or a coverage or an impact not
 * signed, while everything it rests on is signed. A module where the
 * cascade has no such unit is left out.
 */
export function frontStages(cascades: CascadesPageValue, place: ThreadPlace): FrontStage[] {
  return earliestIn(cascades, workOutFront(cascades, (holder) => holder.scopeId === place.scopeId && holder.threadId === place.threadId));
}

/** Whether going through the cascade of the thread at `place` finds a unit of a stage in its Signable group: one its Hold holds there that the spec owner can sign now. */
export function signableHeldIn(cascades: CascadesPageValue, place: ThreadPlace, stage: FrontStage): boolean {
  return Object.entries(cascades.view.holds).some(([unitId, holder]) => {
    if (holder.scopeId !== place.scopeId || holder.threadId !== place.threadId) return false;
    const where = unitPlace(cascades, unitId);
    return where?.scopeId === stage.scopeId && where.register === stage.register && where.store.signable(unitId);
  });
}
