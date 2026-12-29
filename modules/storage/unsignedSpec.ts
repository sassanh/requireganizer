import { createProjectStore, PRODUCT_LEVEL_ID, type ProjectStore, workflowOf } from "modules";
import type { Store } from "store";
import { forgetItems, letGoOfUnnamed } from "workflow";

import type { ModuleContent, ProjectState, RegisterContent, StageContent, StoredItem } from "./projectState";

/** A state with every register's content made anew by `map`, given the scope's id and the register's id. */
function mapRegisters(state: ProjectState, map: (scopeId: string, register: string, content: RegisterContent | StageContent) => RegisterContent | StageContent): ProjectState {
  const mapped = (scopeId: string, content: ModuleContent): ModuleContent => ({
    ...content,
    registers: Object.fromEntries(Object.entries(content.registers).map(([register, stored]) => [register, map(scopeId, register, stored)])),
  });
  return { ...state, productLevel: mapped(PRODUCT_LEVEL_ID, state.productLevel), modules: state.modules.map((module) => ({ ...module, content: mapped(module.id, module.content) })) };
}

const isStage = (scopeId: string, register: string, content: RegisterContent | StageContent): content is StageContent =>
  workflowOf(scopeId).storedAsStage<RegisterContent, StageContent>(register, content);

/** Each scope of a store by the id the project holds it under. */
function scopesById(store: ProjectStore): Map<string, Store> {
  return new Map(store.allScopes.map((scope) => [store.idOf(scope), scope]));
}

/**
 * The items of `neverSigned` that nothing a state holds names, and those only
 * they named. What leaving an item out leaves unnamed shows once it is gone,
 * so they are let go of on a store of their own.
 */
function unnamedOf(state: ProjectState, neverSigned: ReadonlySet<string>): Set<string> {
  const { heldScopes } = createProjectStore(state, []);
  const unnamed = new Set<string>();
  for (;;) {
    letGoOfUnnamed(heldScopes);
    const named = new Set(heldScopes.flatMap((scope) => [...scope.namedItems]));
    const next = new Set(heldScopes.flatMap((scope) => [...scope.storedIndex.keys()].filter((id) => neverSigned.has(id) && !named.has(id))));
    if (next.size === 0) return unnamed;
    forgetItems(heldScopes, next);
    for (const id of next) unnamed.add(id);
  }
}

/**
 * A state as an export without signatures holds it, from one whose items
 * already carry no signature: what each item rests on and what each stage
 * took in are the versions the state holds now, but for an item of an
 * archived module, whose version rested on stays, so it keeps nothing else
 * of how the spec came to be; and, where `neverSigned` names items, each of them
 * that nothing the state holds names is left out, as is anything that only
 * it named, each thread on one keeping what the item said. Removed items that
 * left their registers go as they do in any export.
 */
export function unsignedSpec(state: ProjectState, neverSigned: ReadonlySet<string>): ProjectState {
  // What it rested on and took in names items of no use any more, so it names nothing while what is named is worked out.
  const intakeOf = new Map<string, string[]>();
  const basisOf = new Map<string, StoredItem["basis"]>();
  const store = createProjectStore(mapRegisters(state, (scopeId, register, content) => {
    for (const { id, basis } of content.items) basisOf.set(id, basis);
    const items = content.items.map((item): StoredItem => ({ ...item, basis: {} }));
    if (!isStage(scopeId, register, content)) return { ...content, items };
    intakeOf.set(`${scopeId}/${register}`, Object.keys(content.intake));
    return { ...content, items, intake: {} };
  }), []);
  // They go together, so that a thread on any of them keeps the code it has with all of them there.
  forgetItems(store.heldScopes, unnamedOf(store.state, neverSigned));
  letGoOfUnnamed(store.heldScopes);
  const scopes = scopesById(store);
  return mapRegisters(store.state, (scopeId, register, content) => {
    const scope = scopes.get(scopeId)!;
    const items = content.items.map((item): StoredItem => {
      const node = scope.storedIndex.get(item.id)?.item;
      return node == null ? item : { ...item, basis: scope.currentBasisOf(node, basisOf.get(item.id)) };
    });
    if (!isStage(scopeId, register, content)) return { ...content, items };
    const intake = Object.fromEntries((intakeOf.get(`${scopeId}/${register}`) ?? []).flatMap((id) => {
      const version = scope.findLinked(id)?.version;
      return version == null ? [] : [[id, version]];
    }));
    return { ...content, items, intake };
  });
}

/**
 * A state an export without signatures holds, as its import reads it: every
 * item, coverage and impact signed by the spec owner, at no known time, so
 * that the spec it holds is the agreed spec.
 */
export function signedThroughout(state: ProjectState): ProjectState {
  const store = createProjectStore(state, []);
  for (const scope of store.allScopes) scope.signImported();
  return store.state;
}
