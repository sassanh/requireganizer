import { isRecord } from "lib/json";
import { workflowOf } from "modules";

/** Where the spec owner's focus is: a unit of a register of a module or of the product level, by `PRODUCT_LEVEL_ID`, or, with no unit, the register itself. */
export interface FocusPlace {
  scopeId: string;
  register: string;
  unitId: string | null;
}

/**
 * Where a move in the history puts the focus: on something the step it made
 * or took back changed, or moved the focus to; or, with none of that there
 * after it, `standsIn`, on what is in its place or where the focus was.
 */
export interface MovedFocus {
  place: FocusPlace;
  standsIn: boolean;
}

/** A place that is a unit, not a register itself. */
export type UnitPlace = FocusPlace & { unitId: string };

export function isFocusPlace(value: unknown): value is FocusPlace {
  return (
    isRecord(value) &&
    typeof value.scopeId === "string" &&
    typeof value.register === "string" &&
    (value.unitId === null || typeof value.unitId === "string")
  );
}

export function isUnitPlace(value: unknown): value is UnitPlace {
  return isFocusPlace(value) && value.unitId !== null;
}

export function sameFocusPlace(left: FocusPlace | null, right: FocusPlace | null): boolean {
  return left === right || (left != null && right != null && left.scopeId === right.scopeId && left.register === right.register && left.unitId === right.unitId);
}

/** The place of the product level or of a module, by its id, in the order the page shows them; lower comes first. */
export type ScopeRank = (scopeId: string) => number;

/** The rank of each scope `scopes` names, in the order the page shows them, and of any other after them, such as a module only an earlier state holds. */
export function scopeRankOf(scopes: readonly string[]): ScopeRank {
  const places = new Map(scopes.map((id, index) => [id, index]));
  return (scopeId) => places.get(scopeId) ?? scopes.length;
}

/**
 * A place's key in the order the page shows places: its scope's rank, its
 * register's place in its scope's workflow, then, for a unit, its position
 * among its register's units, which `positionOf` gives. A register itself
 * comes before its units.
 */
export function placeKey<Place extends FocusPlace>(place: Place, rankOf: ScopeRank, positionOf: (place: Place & { unitId: string }) => number): number[] {
  const key = [rankOf(place.scopeId), workflowOf(place.scopeId).registerIds.indexOf(place.register)];
  return place.unitId == null ? key : [...key, positionOf({ ...place, unitId: place.unitId })];
}

/** Orders two place keys: part by part, the first part first, and a key before every longer key it begins. */
export function comparePlaceKeys(left: readonly number[], right: readonly number[]): number {
  const differs = left.findIndex((part, index) => index < right.length && part !== right[index]);
  return differs === -1 ? left.length - right.length : left[differs]! - right[differs]!;
}

/** Places in the order the page shows them, by `placeKey`; places of one key keep their order. */
export function inPageOrder<Place extends FocusPlace>(places: readonly Place[], rankOf: ScopeRank, positionOf: (place: Place & { unitId: string }) => number): Place[] {
  return places
    .map((place) => ({ place, key: placeKey(place, rankOf, positionOf) }))
    .sort((left, right) => comparePlaceKeys(left.key, right.key))
    .map(({ place }) => place);
}
