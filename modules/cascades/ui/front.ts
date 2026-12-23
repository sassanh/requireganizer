import { computed, type IComputedValue } from "mobx";

import type { Store } from "store";
import { mentionMarkup, SignableCategory } from "workflow";

import type { ThreadPlace } from "../record";
import { type FrontView, registerKey } from "../view";
import type { CascadesPageValue } from "./context";

/** A register at the front of a cascade, by the id of its module or of the product level, with the unsettled units of the cascade there. */
export type FrontLine = Pick<FrontView, "scopeId" | "register" | "units">;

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
 * The front of the cascade of the thread at `place`, as the host works it
 * out: for each module or the product level, in the order the page lists
 * them, its earliest stage and each of its other registers holding a unit
 * of the cascade that is unsettled while everything it rests on is signed,
 * each with where the work there stands.
 */
export function threadFront(cascades: CascadesPageValue, place: ThreadPlace): FrontView[] {
  return cascades.view.cascades.find(({ scopeId, threadId }) => scopeId === place.scopeId && threadId === place.threadId)?.front ?? [];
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

/** A register at the front, as the page names it: its module's name, where the project has modules, and its label. */
export function frontLabel(cascades: CascadesPageValue, line: Pick<FrontLine, "scopeId" | "register">): string {
  const name = cascades.scopes.find(({ id }) => id === line.scopeId)?.name ?? null;
  return [name, cascades.scopeStore(line.scopeId)?.registerLabel(line.register) ?? line.register].filter((part) => part != null).join(" · ");
}

/** The items out of date at a register at the front, and the items of an earlier stage nothing there covers yet, each by id. */
function toWrite(cascades: CascadesPageValue, line: FrontLine): { outOfDate: string[]; uncovered: string[] } {
  const store = cascades.scopeStore(line.scopeId);
  const outOfDate: string[] = [];
  const uncovered: string[] = [];
  for (const unitId of line.units) {
    const state = store?.unitState(unitId);
    if (state?.kind === "item" && state.signsAs === SignableCategory.OutOfDate) outOfDate.push(unitId);
    else if (state?.kind === "coverage" && state.referencing.length === 0) uncovered.push(state.itemId);
  }
  return { outOfDate, uncovered };
}

/**
 * The message that asks an agent to write the registers of `lines`, as the
 * spec owner's own words to send: for each, by its module and label, the
 * items out of date there, those nothing there covers yet, and those a
 * finding or a choice is open on in the thread at `place`, each as a marked
 * mention; to update them or say why they can stay as they are; and
 * to mark each register done once nothing more needs changing there.
 */
export function writeRequest(cascades: CascadesPageValue, place: ThreadPlace, lines: readonly FrontLine[]): string {
  const notes = cascades.view.cascades.find(({ scopeId, threadId }) => scopeId === place.scopeId && threadId === place.threadId)?.notes ?? [];
  const mention = (itemId: string) => {
    const store = unitPlace(cascades, itemId)?.store;
    return mentionMarkup(store?.codeOf(itemId) ?? itemId, itemId);
  };
  const rows = lines.map((line) => {
    const { outOfDate, uncovered } = toWrite(cascades, line);
    const noted = notes.flatMap(({ body }) => {
      if (body.kind === "pointer") return [];
      const at = unitPlace(cascades, body.unitId);
      return at?.scopeId === line.scopeId && at.register === line.register ? [{ kind: body.kind, itemId: body.itemId }] : [];
    });
    const openOn = (kind: "finding" | "choice") => [...new Set(noted.flatMap((note) => (note.kind === kind ? [note.itemId] : [])))];
    const listed = (what: string, itemIds: readonly string[]) => (itemIds.length === 0 ? [] : [`${what}: ${itemIds.map(mention).join(", ")}`]);
    const parts = [...listed("out of date", outOfDate), ...listed("not covered yet", uncovered), ...listed("open findings on", openOn("finding")), ...listed("open choices on", openOn("choice"))];
    return `- ${frontLabel(cascades, line)}: ${parts.length === 0 ? "finish the work there" : parts.join("; ")}`;
  });
  return ["Please update these, or say why they can stay as they are, and mark each register done once nothing more needs changing there:", ...rows].join("\n");
}

/** "1 impact", "7 impacts". */
const counted = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/**
 * What is pending at a register at the front, one short line for each kind
 * of unit there: changes to sign, items out of date, items of an earlier
 * stage nothing in the stage covers yet, by their kind, coverages and
 * impacts to sign.
 */
export function frontSummary(cascades: CascadesPageValue, stage: FrontLine): string[] {
  const store = cascades.scopeStore(stage.scopeId);
  if (store == null) return [];
  let changes = 0;
  let outOfDate = 0;
  let coverages = 0;
  let impacts = 0;
  const uncovered = new Map<string, { plural: string; count: number }>();
  for (const unitId of stage.units) {
    const state = store.unitState(unitId);
    if (state?.kind === "item") {
      if (state.signsAs === SignableCategory.OutOfDate) outOfDate += 1;
      else changes += 1;
    } else if (state?.kind === "impact") {
      impacts += 1;
    } else if (state?.kind === "coverage" && state.referencing.length > 0) {
      coverages += 1;
    } else if (state?.kind === "coverage") {
      const covered = unitPlace(cascades, state.itemId);
      const coveredState = covered?.store.unitState(state.itemId);
      const kind = coveredState?.kind === "item" ? covered!.store.workflow.kind(coveredState.itemKind) : null;
      const label = kind?.label.toLowerCase() ?? "item";
      const entry = uncovered.get(label) ?? { plural: kind?.plural.toLowerCase() ?? "items", count: 0 };
      uncovered.set(label, { ...entry, count: entry.count + 1 });
    }
  }
  return [
    ...(changes > 0 ? [`${counted(changes, "change", "changes")} to sign`] : []),
    ...(outOfDate > 0 ? [`${outOfDate} out of date`] : []),
    ...[...uncovered].map(([label, { plural, count }]) => `${counted(count, label, plural)} nothing covers yet`),
    ...(coverages > 0 ? [`${counted(coverages, "coverage", "coverages")} to sign`] : []),
    ...(impacts > 0 ? [`${counted(impacts, "impact", "impacts")} to sign`] : []),
  ];
}
