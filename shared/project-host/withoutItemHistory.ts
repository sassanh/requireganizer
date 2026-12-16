import type { IJsonPatch } from "mobx-state-tree";

import { isRecord } from "lib/json";

/**
 * Whether a value is an item as a register stores it: only an item has
 * these keys together, so the page's copy is told apart from any other
 * record of the project.
 */
function isStoredItem(value: Record<string, unknown>): boolean {
  return "id" in value && "kind" in value && "content" in value && "signature" in value && "removed" in value && Array.isArray(value.history);
}

/**
 * A value of the project's store as the page holds it: every item in it
 * without its kept versions, which the page reads only when the spec owner
 * asks for an item's history. The rest, its added time included, is as it
 * is.
 */
export function withoutItemHistory<Value>(value: Value): Value {
  if (Array.isArray(value)) return value.map(withoutItemHistory) as Value;
  if (!isRecord(value)) return value;
  if (isStoredItem(value)) return ((value.history as unknown[]).length === 0 ? value : { ...value, history: [] }) as Value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, withoutItemHistory(entry)])) as Value;
}

/** Whether a patch's path reaches into an item's kept versions: `…/items/N/history…`. */
function reachesItemHistory(path: string): boolean {
  return /\/items\/\d+\/history(?:\/|$)/.test(path);
}

/** The store's patches as the page takes them: none reaching an item's kept versions, and each value without them. */
export function pagePatches(patches: readonly IJsonPatch[]): IJsonPatch[] {
  return patches.flatMap((patch) => {
    if (reachesItemHistory(patch.path)) return [];
    return [patch.value === undefined ? patch : { ...patch, value: withoutItemHistory(patch.value) }];
  });
}
