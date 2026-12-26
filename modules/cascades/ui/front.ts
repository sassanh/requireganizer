import { computed, type IComputedValue } from "mobx";

import { counted } from "utilities";

import type { FrontWork, RegisterToSign, RegisterWork } from "../desk";
import type { BehindRegister, BlockedRegister } from "../front";
import { unitPlace } from "../namedScopes";
import type { RegisterAt, ThreadPlace } from "../record";
import { type CascadeView, type NoteView, registerKey } from "../view";
import type { CascadesPageValue } from "./context";

/** The cascade of the thread at `place`, as the host gives it; none for a thread with nothing to show. */
function cascadeAt(cascades: CascadesPageValue, place: ThreadPlace): CascadeView | undefined {
  return cascades.view.cascades.find(({ scopeId, threadId }) => scopeId === place.scopeId && threadId === place.threadId);
}

/** The front of the cascade of the thread at `place`, as the host works it out, each register with whose turn it is there. */
export function threadFront(cascades: CascadesPageValue, place: ThreadPlace): FrontWork[] {
  return cascadeAt(cascades, place)?.front ?? [];
}

/** The registers off the front of the cascade of the thread at `place` with a finding or a choice to address now. */
export function offFront(cascades: CascadesPageValue, place: ThreadPlace): RegisterWork[] {
  return cascadeAt(cascades, place)?.offFront ?? [];
}

/** The findings, choices and pointers open in the thread at `place`. */
export function openNotes(cascades: CascadesPageValue, place: ThreadPlace): NoteView[] {
  return cascadeAt(cascades, place)?.notes ?? [];
}

/** The registers with something reviewed to sign in the thread at `place`, whatever else is left there. */
export function toSign(cascades: CascadesPageValue, place: ThreadPlace): RegisterToSign[] {
  return cascadeAt(cascades, place)?.toSign ?? [];
}

/** The registers where the work of the cascade of the thread at `place` waits for other registers of it, each with those to go to first. */
export function behind(cascades: CascadesPageValue, place: ThreadPlace): BehindRegister[] {
  return cascadeAt(cascades, place)?.behind ?? [];
}

/** The registers where the cascade of the thread at `place` waits only for signatures on items outside it, but those its front lists already: at it, off it or behind it, or with something reviewed to sign. */
export function blocked(cascades: CascadesPageValue, place: ThreadPlace): BlockedRegister[] {
  const cascade = cascadeAt(cascades, place);
  if (cascade == null) return [];
  const listed = new Set([...cascade.front, ...cascade.offFront, ...cascade.behind, ...cascade.toSign].map(({ scopeId, register }) => registerKey(scopeId, register)));
  return cascade.blocked.filter(({ scopeId, register }) => !listed.has(registerKey(scopeId, register)));
}

/** Whether the "Cascade front" list of the thread at `place` is empty, as nothing is left to do there. */
export function frontListEmpty(cascades: CascadesPageValue, place: ThreadPlace): boolean {
  return [threadFront, offFront, toSign, behind, blocked].every((listed) => listed(cascades, place).length === 0);
}

/** What a blocked register waits for: "5 unsigned acceptance criteria outside this thread", or "items" where they are of more than one kind. */
export function waitsFor(cascades: CascadesPageValue, { by }: BlockedRegister): string {
  const kinds = new Set(
    by.flatMap((itemId) => {
      const store = unitPlace(cascades, itemId)?.store;
      const state = store?.unitState(itemId);
      return store == null || state?.kind !== "item" ? [] : [store.workflow.kind(state.itemKind)];
    }),
  );
  const { label, plural } = kinds.size === 1 ? [...kinds][0]! : { label: "item", plural: "items" };
  return `${counted(by.length, `unsigned ${label.toLowerCase()}`, `unsigned ${plural.toLowerCase()}`)} outside this thread`;
}

/** Each register at the front of any open cascade, by `registerKey`, for each module or the product level: the earliest of the stages and every other register. */
function workOutOpenFront(cascades: CascadesPageValue): Set<string> {
  const at = new Set(cascades.view.cascades.flatMap(({ front }) => front.map(({ scopeId, register }) => registerKey(scopeId, register))));
  return new Set(
    cascades.scopes.flatMap(({ id: scopeId }) => {
      const workflow = cascades.scopeStore(scopeId)?.workflow;
      if (workflow == null) return [];
      const here = workflow.registerIds.filter((register) => at.has(registerKey(scopeId, register)));
      const stage = here.find((register) => workflow.isStage(register));
      return here.filter((register) => register === stage || !workflow.isStage(register)).map((register) => registerKey(scopeId, register));
    }),
  );
}

const openFrontOf = new WeakMap<CascadesPageValue, IComputedValue<ReadonlySet<string>>>();

/**
 * The front of every open cascade together, by the `registerKey` of each
 * register at it: in each module or the product level, the earliest of the
 * stages at any of their fronts, and each other register at one. Worked out
 * once for each view of the host's, for every register's mark that reads it.
 */
export function openFront(cascades: CascadesPageValue): ReadonlySet<string> {
  let value = openFrontOf.get(cascades);
  if (value == null) {
    value = computed(() => workOutOpenFront(cascades));
    openFrontOf.set(cascades, value);
  }
  return value.get();
}

/** A register as a sentence names it: after its module's name, such as "Catalog's Features"; by its label alone on the product level, and where the project has no modules. */
export function registerInSentence({ scopeStore }: CascadesPageValue, { scopeId, register }: RegisterAt): string {
  const store = scopeStore(scopeId);
  if (store == null) return register;
  const moduleName = store.ownName();
  const label = store.workflow.registerLabelIn(register, moduleName);
  return moduleName == null || store.workflow.register(register).namedByModule === true ? label : `${moduleName}'s ${label}`;
}
