import type { Store } from "store";
import { LinkReason } from "workflow";

import { type ProjectCascades, reachedFrom, unitSigned, unsignedUnder } from "./holds";
import { type RegisterAt, registerAtKey } from "./record";

/** A unit a cascade holds that is unsettled, to sign or to write: an item with something new to sign, a draft or one out of date, or a coverage or an impact whose signature does not count; with the items it rests on that are not signed. */
interface UnsettledUnit {
  unitId: string;
  under: string[];
}

/** A register where a cascade holds something unsettled, with each such unit. */
export interface UnsettledRegister extends RegisterAt {
  store: Store;
  units: UnsettledUnit[];
}

/** A register with work to do now: the units the cascade holds there that are unsettled and rest only on what is signed, and every unit it holds there that is unsettled. */
export interface FrontRegister extends RegisterAt {
  units: string[];
  unsettled: string[];
}

/** A register whose work waits for signatures outside the cascade, with the items to sign first, by id. */
export interface BlockedRegister extends RegisterAt {
  by: string[];
}

/** A register whose work waits for other registers of its cascade, with those of them to go to first: each has work now, or waits only for signatures outside the cascade. */
export interface BehindRegister extends RegisterAt {
  after: RegisterAt[];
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

/** The registers where the cascade of a thread holds something unsettled, in the order the project shows the product level and the modules and each lists its registers; none for a cascade that holds nothing, such as a parked one. */
export function unsettledRegisters(cascades: ProjectCascades, threadId: string): UnsettledRegister[] {
  const { project } = cascades;
  const unitsIn = new Map<string, UnsettledUnit[]>();
  for (const [unitId, store] of cascades.holdOf(threadId)?.units ?? []) {
    const register = store.unitState(unitId)?.register;
    if (register == null || unitSigned(store, unitId)) continue;
    const key = registerAtKey({ scopeId: project.idOf(store), register });
    const units = unitsIn.get(key) ?? [];
    unitsIn.set(key, units);
    units.push({ unitId, under: unsignedUnder(store, unitId, (itemId) => cascades.workStoreOf(itemId)) });
  }
  return project.scopesTakingPart.flatMap((store) => {
    const scopeId = project.idOf(store);
    return store.workflow.registerIds.flatMap((register) => {
      const units = unitsIn.get(registerAtKey({ scopeId, register }));
      return units == null ? [] : [{ scopeId, register, store, units }];
    });
  });
}

/**
 * The registers of one cascade with work on signed ground, of those where it
 * holds something `unsettled`: in each module or the product level, the
 * earliest of its stages, and each of its other registers, holding an
 * unsettled unit while every item that one rests on is signed. A stage
 * `openToWrites` says is closed to the cascade's writes is left out: the
 * cascade holds something unsigned in a stage it builds on, so the work
 * there cannot be done yet. The front of the cascade is these, but for those
 * that wait for another register, as `waitsIn` says.
 */
export function readyRegisters(unsettled: readonly UnsettledRegister[], openToWrites: (at: RegisterAt) => boolean): FrontRegister[] {
  const staged = new Set<string>();
  return unsettled.flatMap(({ scopeId, register, store, units }) => {
    const ready = units.filter(({ under }) => under.length === 0);
    if (ready.length === 0) return [];
    if (store.workflow.isStage(register)) {
      if (staged.has(scopeId) || !openToWrites({ scopeId, register })) return [];
      staged.add(scopeId);
    }
    return [{ scopeId, register, units: ready.map(({ unitId }) => unitId), unsettled: units.map(({ unitId }) => unitId) }];
  });
}

/**
 * Which other registers each register of a module or the product level waits
 * for in one cascade: those where the cascade holds something `unsettled`
 * that its items can rest on, directly or through other registers, whether
 * or not any of them does now. `canRestOn` gives, by key, the registers a
 * register's items can rest on by the links they may have; an unsettled unit
 * leads to the register holding an unsigned item it rests on as well,
 * though no new link may lead there, as when the module dependency that let
 * it was removed since. With such links, two registers can lead to each
 * other: then neither waits for the other, so that something is always
 * first.
 */
export function waitsIn(unsettled: readonly UnsettledRegister[], canRestOn: (register: string) => ReadonlySet<string>, registerOf: (itemId: string) => RegisterAt | null): (at: RegisterAt) => RegisterAt[] {
  const held = new Map(
    unsettled.map(({ scopeId, register, units }) => {
      const at = { scopeId, register };
      const restsOn = new Set(units.flatMap(({ under }) => under.flatMap((itemId) => registerOf(itemId) ?? [])).map(registerAtKey));
      return [registerAtKey(at), { at, restsOn }] as const;
    }),
  );
  const known = new Map<string, ReadonlySet<string>>();
  const leadsTo = (from: string): ReadonlySet<string> => {
    const before = known.get(from);
    if (before != null) return before;
    const reached = new Set(
      reachedFrom([from], (key) => {
        const allowed = canRestOn(key);
        const restsOn = held.get(key)?.restsOn;
        return [...held.keys()].filter((other) => allowed.has(other) || restsOn?.has(other) === true);
      }),
    );
    known.set(from, reached);
    return reached;
  };
  return (at) => {
    const own = registerAtKey(at);
    return [...held].flatMap(([key, other]) => (leadsTo(own).has(key) && !leadsTo(key).has(own) ? [other.at] : []));
  };
}

/**
 * The registers where one cascade waits only for signatures outside it, of
 * those where it holds something `unsettled`: each holding an unsettled unit
 * that rests on unsigned items, none of them the cascade's own, with those
 * items. A stage `openToWrites` says is closed to the cascade's writes is
 * left out, since the cascade's own work in a stage it builds on comes
 * first.
 */
export function blockedOutside(unsettled: readonly UnsettledRegister[], openToWrites: (at: RegisterAt) => boolean): BlockedRegister[] {
  const own = new Set(unsettled.flatMap(({ units }) => units.map(({ unitId }) => unitId)));
  return unsettled.flatMap(({ scopeId, register, store, units }) => {
    const by = new Set(units.flatMap(({ under }) => (under.some((itemId) => own.has(itemId)) ? [] : under)));
    return by.size === 0 || (store.workflow.isStage(register) && !openToWrites({ scopeId, register })) ? [] : [{ scopeId, register, by: [...by] }];
  });
}
