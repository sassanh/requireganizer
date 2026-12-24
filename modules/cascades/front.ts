import type { Store } from "store";
import { LinkReason } from "workflow";

import { unsignedUnder } from "./holds";

/** A unit a cascade holds, with the module or the product level holding it, by its id, and its register there. */
export interface HeldUnitPlace {
  unitId: string;
  scopeId: string;
  store: Store;
  register: string;
}

/** A register at a cascade's front: its module or the product level, by id, the register, the units the cascade holds there that are unsettled and rest only on what is signed, and every unit it holds there that is unsettled. */
export interface FrontRegister {
  scopeId: string;
  register: string;
  units: string[];
  unsettled: string[];
}

/** A register whose work waits for signatures outside the cascade: its module or the product level, by id, the register, and the items to sign first, by id. */
export interface BlockedRegister {
  scopeId: string;
  register: string;
  by: string[];
}

/** Whether a unit is unsettled: an item with something new to sign, a draft or one out of date, or a coverage or an impact whose signature does not count. */
export function unsettled(store: Store, unitId: string): boolean {
  const state = store.unitState(unitId);
  if (state == null) return false;
  return state.kind === "item" ? state.signsAs != null : !state.signatureCounts;
}

/** Whether a unit is an item to write again: an item it links to changed or was removed since it was written. One that only waits for the signature of what it links to is not. */
export function isOutOfDate(store: Store, unitId: string): boolean {
  const state = store.unitState(unitId);
  return state?.kind === "item" && !state.removed && state.outOfDateCauses.some(({ reasons }) => reasons.includes(LinkReason.Changed) || reasons.includes(LinkReason.Removed));
}

/** Whether a unit is a coverage with no item of its stage referencing the item it is of, and with no signature that counts. */
export function isUncovered(store: Store, unitId: string): boolean {
  const state = store.unitState(unitId);
  return state?.kind === "coverage" && !state.signatureCounts && state.referencing.length === 0;
}

/**
 * The front of one cascade, from the units it holds: for each module or the
 * product level, in the order of `scopeOrder`, the earliest of its stages,
 * and each of its other registers, such as the domain model, holding a unit
 * of the cascade that is unsettled, to sign or to write, while every item it
 * rests on is signed; each register in the order its workflow lists them,
 * with those units, and every unsettled unit the cascade holds there. A
 * stage `openToWrites` says is closed to the cascade's writes is left out:
 * the cascade holds something unsigned in a stage it builds on, so the work
 * there cannot be done yet. So is a module where nothing is left.
 */
export function cascadeFront(
  held: Iterable<HeldUnitPlace>,
  storeOfItem: (itemId: string) => Store | null,
  openToWrites: (scopeId: string, register: string) => boolean,
  scopeOrder: readonly string[],
): FrontRegister[] {
  const unsettledIn = new Map<string, Map<string, string[]>>();
  const ready = new Map<string, Map<string, string[]>>();
  const stores = new Map<string, Store>();
  for (const { unitId, scopeId, store, register } of held) {
    if (!unsettled(store, unitId)) continue;
    stores.set(scopeId, store);
    const registers = unsettledIn.get(scopeId) ?? new Map<string, string[]>();
    unsettledIn.set(scopeId, registers);
    registers.set(register, [...(registers.get(register) ?? []), unitId]);
    if (unsignedUnder(store, unitId, storeOfItem).length > 0) continue;
    const readyHere = ready.get(scopeId) ?? new Map<string, string[]>();
    ready.set(scopeId, readyHere);
    readyHere.set(register, [...(readyHere.get(register) ?? []), unitId]);
  }
  return scopeOrder.flatMap((scopeId): FrontRegister[] => {
    const store = stores.get(scopeId);
    const readyHere = ready.get(scopeId);
    if (store == null || readyHere == null) return [];
    const { workflow } = store;
    const stage = workflow.registerIds.find((register) => workflow.isStage(register) && readyHere.has(register) && openToWrites(scopeId, register));
    return workflow.registerIds.flatMap((register) =>
      readyHere.has(register) && (register === stage || !workflow.isStage(register)) ? [{ scopeId, register, units: readyHere.get(register)!, unsettled: unsettledIn.get(scopeId)!.get(register)! }] : [],
    );
  });
}

/**
 * The registers where one cascade, by the units it holds, waits only for
 * signatures outside it: each holding an unsettled unit of the cascade that
 * rests on unsigned items, none of them the cascade's own, with those items;
 * in the order `scopeOrder` and each workflow list them. A stage
 * `openToWrites` says is closed to the cascade's writes is left out, since
 * the cascade's own work in a stage it builds on comes first.
 */
export function blockedOutside(
  held: readonly HeldUnitPlace[],
  storeOfItem: (itemId: string) => Store | null,
  openToWrites: (scopeId: string, register: string) => boolean,
  scopeOrder: readonly string[],
): BlockedRegister[] {
  const own = new Set(held.map(({ unitId }) => unitId));
  const waiting = held.flatMap((unit) => {
    const under = unsettled(unit.store, unit.unitId) ? unsignedUnder(unit.store, unit.unitId, storeOfItem) : [];
    return under.length === 0 || under.some((itemId) => own.has(itemId)) ? [] : [{ ...unit, under }];
  });
  return scopeOrder.flatMap((scopeId) => {
    const here = waiting.filter((unit) => unit.scopeId === scopeId);
    const workflow = here[0]?.store.workflow;
    if (workflow == null) return [];
    return workflow.registerIds.flatMap((register): BlockedRegister[] => {
      const by = new Set(here.flatMap((unit) => (unit.register === register ? unit.under : [])));
      return by.size === 0 || (workflow.isStage(register) && !openToWrites(scopeId, register)) ? [] : [{ scopeId, register, by: [...by] }];
    });
  });
}
