import { comparePlaceKeys, type FocusPlace, inPageOrder, type ScopeRank, placeKey, type StateDifference, type UnitPlace } from "history";
import type { PreviewMarks, RemovedUnitMark, ThreadMark, UnitMark } from "workflow/ui";
export { shownWithRemoved } from "workflow/ui";

/** What a preview marks in one of its modules, or in the product level by `PRODUCT_LEVEL_ID`, from how its state differs from the project now. */
export function previewMarksOf(difference: StateDifference, moduleId: string): PreviewMarks {
  const units = difference.units.filter((unit) => unit.moduleId === moduleId);
  const marks = new Map<string, UnitMark>();
  const removed = new Map<string, RemovedUnitMark[]>();
  const threads = new Map<string, (ThreadMark & { threadId: string })[]>();
  const counts = new Map<string, number>();
  for (const thread of difference.threads.filter((entry) => entry.moduleId === moduleId)) {
    counts.set(thread.register, (counts.get(thread.register) ?? 0) + 1);
    threads.set(thread.register, [
      ...(threads.get(thread.register) ?? []),
      {
        threadId: thread.threadId,
        unitId: thread.unitId,
        label: thread.label,
        text: thread.text,
        messagesAdded: thread.messagesAdded,
        messagesRemoved: thread.messagesRemoved,
        resolutionDiffers: thread.resolutionDiffers,
        onlyNow: thread.onlyNow,
      },
    ]);
  }
  for (const unit of units) {
    counts.set(unit.register, (counts.get(unit.register) ?? 0) + 1);
    switch (unit.change) {
      case "add":
        marks.set(unit.unitId, { change: "add" });
        break;
      case "change":
        marks.set(unit.unitId, {
          change: "change",
          content: unit.content,
          signature: unit.signature,
          threads: unit.threads,
          place: unit.place,
          versionNow: unit.versionNow,
        });
        break;
      case "remove":
        removed.set(unit.register, [
          ...(removed.get(unit.register) ?? []),
          { unitId: unit.unitId, unitKind: unit.unitKind, itemKind: unit.itemKind, label: unit.label, textNow: unit.textNow, after: unit.after },
        ]);
        break;
    }
  }
  return {
    of: (unitId) => marks.get(unitId) ?? null,
    removed: (register) => removed.get(register) ?? [],
    threads: (register) => threads.get(register) ?? [],
    count: (register) => counts.get(register) ?? 0,
  };
}

/**
 * The mark of a preview after or before the place with the focus, in the
 * order the page shows places, across registers, modules and the product
 * level, wrapping around; null when nothing is marked. `rankOf` gives the
 * place of the product level or of a module in the order the page shows
 * them, and `positionOf` a unit's position among its register's marks as the
 * preview shows them.
 */
export function adjacentMark(
  difference: StateDifference,
  focus: FocusPlace | null,
  direction: 1 | -1,
  rankOf: ScopeRank,
  positionOf: (place: UnitPlace) => number,
): UnitPlace | null {
  const marks = inPageOrder<UnitPlace>(
    [...difference.units, ...difference.threads].map(({ moduleId, register, unitId }) => ({ moduleId, register, unitId })),
    rankOf,
    positionOf,
  );
  if (direction === -1) marks.reverse();
  const focusKey = focus == null ? null : placeKey(focus, rankOf, positionOf);
  const next = focusKey == null ? undefined : marks.find((mark) => comparePlaceKeys(placeKey(mark, rankOf, positionOf), focusKey) * direction > 0);
  return next ?? marks[0] ?? null;
}
