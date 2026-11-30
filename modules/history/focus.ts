import { isRecord } from "lib/json";

/** Where the spec owner's focus is: a unit of a module's register, or, with no unit, the register itself. */
export interface FocusPlace {
  moduleId: string;
  register: string;
  unitId: string | null;
}

export function isFocusPlace(value: unknown): value is FocusPlace {
  return (
    isRecord(value) &&
    typeof value.moduleId === "string" &&
    typeof value.register === "string" &&
    (value.unitId === null || typeof value.unitId === "string")
  );
}

export function sameFocusPlace(left: FocusPlace | null, right: FocusPlace | null): boolean {
  return left === right || (left != null && right != null && left.moduleId === right.moduleId && left.register === right.register && left.unitId === right.unitId);
}
