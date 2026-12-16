import type { ModuleContent, ProjectState, StoredItem } from "storage";
import { type ItemHistory, type ItemVersion, type KeptVersion, revisionOf, versionIn } from "workflow";

import { PRODUCT_LEVEL_ID } from "./productLevel";

/** An item of a state as the history pass reads it: as stored, with the id of the scope holding it. */
interface ScopedItem {
  scopeId: string;
  item: StoredItem;
}

/** What the history pass changes on one item: its added time and its history as they are to be. */
export interface HistoryUpdate extends ItemHistory {
  scopeId: string;
  itemId: string;
}

/** Each scope's content of a state, by the id the project holds it under. */
function contentsOf(state: ProjectState): Map<string, ModuleContent> {
  return new Map([[PRODUCT_LEVEL_ID, state.productLevel], ...state.modules.map(({ id, content }): [string, ModuleContent] => [id, content])]);
}

/**
 * The items of the registers of `state` that are not the same object in
 * `other`, by id: every item a change added, changed, signed or moved is in
 * one, since a register holding a changed item is itself another object.
 */
function itemsOfChangedRegisters(state: Map<string, ModuleContent>, other: Map<string, ModuleContent>): Map<string, ScopedItem> {
  const items = new Map<string, ScopedItem>();
  for (const [scopeId, content] of state) {
    const otherContent = other.get(scopeId);
    if (otherContent === content) continue;
    for (const [register, stored] of Object.entries(content.registers)) {
      if (otherContent?.registers[register] === stored) continue;
      for (const item of stored.items) items.set(item.id, { scopeId, item });
    }
  }
  return items;
}

/** A version as an item's history keeps it, made at `at`, with no signature yet. */
const kept = (version: ItemVersion, at: string | null): KeptVersion => ({ version, at, signatures: [] });

/**
 * What a change made at `at` adds to the history of each item it touched,
 * from the state before it and the state after it: an item it added was
 * added then; each item whose version it changed has its new version kept,
 * made then; and each signature it gave is marked on the version it
 * covers. An item kept with no history, such as one imported without it,
 * first keeps the version it had before the change, of no known time. An
 * item that left one register for another keeps the history and added time
 * it had there.
 */
export function historyUpdates(before: ProjectState, after: ProjectState, at: string): HistoryUpdate[] {
  const beforeContents = contentsOf(before);
  const afterContents = contentsOf(after);
  const was = itemsOfChangedRegisters(beforeContents, afterContents);
  const now = itemsOfChangedRegisters(afterContents, beforeContents);
  const updates: HistoryUpdate[] = [];
  for (const [itemId, { scopeId, item }] of now) {
    const previous = was.get(itemId) ?? null;
    if (previous?.item === item) continue;
    // A move makes the item anew in its new register, with no history of its own.
    const carried = previous != null && item.history.length === 0 && item.addedAt == null;
    let addedAt = carried ? previous.item.addedAt : item.addedAt;
    let history: KeptVersion[] = [...(carried ? previous.item.history : item.history)];
    if (previous == null && addedAt == null && history.length === 0) addedAt = at;
    if (previous != null && history.length === 0) {
      const version = versionIn(previous.scopeId, previous.item);
      const signature = previous.item.signature;
      history.push({ ...kept(version, null), signatures: signature != null && signature.covers === revisionOf(version) ? [{ signer: signature.signer, at: signature.at }] : [] });
    }
    const version = versionIn(scopeId, item);
    const revision = revisionOf(version);
    const last = history.at(-1);
    if (last == null || revisionOf(last.version) !== revision) history.push(kept(version, at));
    const signature = item.signature;
    if (signature != null && signature !== previous?.item.signature && signature.covers === revision) {
      const current = history.at(-1)!;
      const marked = current.signatures.at(-1);
      if (marked == null || marked.at !== signature.at || JSON.stringify(marked.signer) !== JSON.stringify(signature.signer)) {
        history = [...history.slice(0, -1), { ...current, signatures: [...current.signatures, { signer: signature.signer, at: signature.at }] }];
      }
    }
    if (addedAt !== item.addedAt || !sameHistory(history, item.history)) updates.push({ scopeId, itemId, addedAt, versions: history });
  }
  return updates;
}

/** Whether two histories hold the same entries, each the same object. */
function sameHistory(left: readonly KeptVersion[], right: readonly KeptVersion[]): boolean {
  return left.length === right.length && left.every((entry, index) => entry === right[index]);
}
