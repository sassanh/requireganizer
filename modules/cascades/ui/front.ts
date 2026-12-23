import { computed, type IComputedValue } from "mobx";

import type { Store } from "store";
import { mentionMarkup, SignableCategory } from "workflow";

import type { ThreadPlace } from "../record";
import { type FrontView, type NoteView, registerKey } from "../view";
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

/** A request written into a thread's message box: its text, and whether it holds a choice for the spec owner to fill in before it is sent. */
export interface ThreadRequest {
  text: string;
  decide: boolean;
}

/** How a request asks for each choice it names to be followed. */
const FOLLOW_CHOICES = "Follow my choice under each choice:";

/** The line under a choice that the spec owner fills in before sending. */
export const MY_CHOICE = "My choice:";

/** A finding or a choice open in a thread, on its unit. */
type OpenNote = Extract<NoteView["body"], { kind: "finding" | "choice" }> & { place: { scopeId: string; register: string } | null };

/** The findings and choices open in the thread at `place`, each with the module or the product level and the register holding its unit; those `keeps` takes. */
function openNotesIn(cascades: CascadesPageValue, place: ThreadPlace, keeps: (note: NoteView) => boolean = () => true): OpenNote[] {
  const notes = cascades.view.cascades.find(({ scopeId, threadId }) => scopeId === place.scopeId && threadId === place.threadId)?.notes ?? [];
  return notes.flatMap((note) => {
    const { body } = note;
    if (body.kind === "pointer" || !keeps(note)) return [];
    const at = unitPlace(cascades, body.unitId);
    return [{ ...body, place: at == null ? null : { scopeId: at.scopeId, register: at.register } }];
  });
}

/** An item as a marked mention, by its code now. */
function mentionOf(cascades: CascadesPageValue, itemId: string): string {
  const store = unitPlace(cascades, itemId)?.store;
  return mentionMarkup(store?.codeOf(itemId) ?? itemId, itemId);
}

/** The lines under a register's row naming each choice of `notes`, in its own words, with a line under it for the spec owner's choice. */
function choiceLines(cascades: CascadesPageValue, notes: readonly OpenNote[]): string[] {
  return notes.flatMap((note) => (note.kind === "choice" ? [`  Choice on ${mentionOf(cascades, note.itemId)}: ${note.choice.replace(/\s*\n\s*/g, " ")}`, `  ${MY_CHOICE} `] : []));
}

/**
 * The message that asks an agent to write the registers of `lines`, as the
 * spec owner's own words to send: for each, by its module and label, the
 * items out of date there, those nothing there covers yet, and those a
 * finding is open on in the thread at `place`, each as a marked mention,
 * and under it each choice open there, in its own words, with a line for
 * the spec owner's choice; to update them or say why they can stay as they
 * are, to follow each choice made; and to mark each register done once
 * nothing more needs changing there. It holds a choice to fill in while a
 * choice is open there.
 */
export function writeRequest(cascades: CascadesPageValue, place: ThreadPlace, lines: readonly FrontLine[]): ThreadRequest {
  const notes = openNotesIn(cascades, place);
  let decide = false;
  const rows = lines.flatMap((line) => {
    const { outOfDate, uncovered } = toWrite(cascades, line);
    const noted = notes.filter((note) => note.place?.scopeId === line.scopeId && note.place.register === line.register);
    const findings = [...new Set(noted.flatMap((note) => (note.kind === "finding" ? [note.itemId] : [])))];
    const listed = (what: string, itemIds: readonly string[]) => (itemIds.length === 0 ? [] : [`${what}: ${itemIds.map((itemId) => mentionOf(cascades, itemId)).join(", ")}`]);
    const parts = [...listed("out of date", outOfDate), ...listed("not covered yet", uncovered), ...listed("open findings on", findings)];
    const choices = choiceLines(cascades, noted);
    if (choices.length > 0) decide = true;
    const said = parts.length > 0 ? ` ${parts.join("; ")}` : choices.length > 0 ? "" : " finish the work there";
    return [`- ${frontLabel(cascades, line)}:${said}`, ...choices];
  });
  const ask = `Please update these, or say why they can stay as they are, and mark each register done once nothing more needs changing there${decide ? `. ${FOLLOW_CHOICES}` : ":"}`;
  return { text: [ask, ...rows].join("\n"), decide };
}

/**
 * The message that asks an agent to address what a Review answer of the
 * thread at `place` found, as the spec owner's own words to send: for each
 * register holding a unit one of its findings or choices still open is on,
 * by its module and label, the items its findings are on, each as a marked
 * mention, and under it each of its choices, in its own words, with a line
 * for the spec owner's choice; to update them or say why they can stay as
 * they are, to follow each choice made, and to mark each register done
 * once nothing more needs changing there. Null once nothing it gave is
 * open.
 */
export function addressRequest(cascades: CascadesPageValue, place: ThreadPlace, answerId: string): ThreadRequest | null {
  const notes = openNotesIn(cascades, place, (note) => note.messageId === answerId);
  if (notes.length === 0) return null;
  const registers = new Map<string, { at: { scopeId: string; register: string } | null; notes: OpenNote[] }>();
  for (const note of notes) {
    const key = note.place == null ? "" : registerKey(note.place.scopeId, note.place.register);
    const entry = registers.get(key) ?? { at: note.place, notes: [] };
    entry.notes.push(note);
    registers.set(key, entry);
  }
  const decide = notes.some(({ kind }) => kind === "choice");
  const rows = [...registers.values()].flatMap(({ at, notes: here }) => {
    const findings = [...new Set(here.flatMap((note) => (note.kind === "finding" ? [note.itemId] : [])))];
    const said = findings.length === 0 ? "" : ` findings on ${findings.map((itemId) => mentionOf(cascades, itemId)).join(", ")}`;
    return [`- ${at == null ? "A removed unit" : frontLabel(cascades, at)}:${said}`, ...choiceLines(cascades, here)];
  });
  const ask = `Please address what the Review answer found that is still open, updating what it is on or saying why it can stay as it is, and mark each register done once nothing more needs changing there${decide ? `. ${FOLLOW_CHOICES}` : ":"}`;
  return { text: [ask, ...rows].join("\n"), decide };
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
