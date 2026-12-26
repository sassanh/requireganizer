import { computed, type IComputedValue } from "mobx";

import type { Store } from "store";
import { mentionMarkup, standingForm } from "workflow";

import type { FrontWork, RegisterToSign, RegisterWork } from "../desk";
import type { BehindRegister, BlockedRegister } from "../front";
import type { RegisterAt, ThreadPlace } from "../record";
import { type CascadeView, type NoteView, registerKey } from "../view";
import type { CascadesPageValue } from "./context";

/** The module or the product level holding a unit, and its register; null for a unit none holds. */
export function unitPlace(cascades: CascadesPageValue, unitId: string): { scopeId: string; store: Store; register: string } | null {
  for (const { id } of cascades.scopes) {
    const store = cascades.scopeStore(id);
    const register = store?.unitState(unitId)?.register;
    if (store != null && register != null) return { scopeId: id, store, register };
  }
  return null;
}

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

/** A register at the front, as the page names it: its module's name, where the project has modules, and its label. */
export function frontLabel(cascades: CascadesPageValue, line: RegisterAt): string {
  const name = cascades.scopes.find(({ id }) => id === line.scopeId)?.name ?? null;
  return [name, cascades.scopeStore(line.scopeId)?.registerLabel(line.register) ?? line.register].filter((part) => part != null).join(" · ");
}

/** A register as a sentence names it: after its module's name, such as "Catalog's Features"; by its label alone on the product level, and where the project has no modules. */
export function registerInSentence({ scopeStore }: CascadesPageValue, { scopeId, register }: RegisterAt): string {
  const store = scopeStore(scopeId);
  if (store == null) return register;
  const moduleName = store.ownName();
  const label = store.workflow.registerLabelIn(register, moduleName);
  return moduleName == null || store.workflow.register(register).namedByModule === true ? label : `${moduleName}'s ${label}`;
}

/** A request written into a thread's message box: its text, and whether it holds a choice for the spec owner to make, or leave to the agent, before it is sent. */
export interface ThreadRequest {
  text: string;
  decide: boolean;
}

/** How a request asks for each choice it names to be followed. */
const FOLLOW_CHOICES = "Follow my choice under each choice:";

/** The line under a choice for the spec owner's own: what follows is replaced with it, or, left as it is, leaves the choice to the agent. */
const MY_CHOICE = "My choice: (you choose, and tell me why)";

/** A finding or a choice open in a thread, on its unit. */
type FoundNote = Extract<NoteView["body"], { kind: "finding" | "choice" }>;

/** Those of `notes` that are open in the thread at `place`, as it shows them. */
function foundNotes(cascades: CascadesPageValue, place: ThreadPlace, notes: RegisterWork["notes"]): FoundNote[] {
  const open = cascadeAt(cascades, place)?.notes ?? [];
  const ids = new Set(notes.map(({ id }) => id));
  return open.flatMap(({ id, body }) => (body.kind !== "pointer" && ids.has(id) ? [body] : []));
}

/** An item as a marked mention the way a text keeps it, by its id and the form its name stands alone in: its code would depend on the module it is read in. */
function mentionOf(cascades: CascadesPageValue, itemId: string): string {
  const item = unitPlace(cascades, itemId)?.store.namedItem(itemId);
  return mentionMarkup("", itemId, item == null ? null : standingForm(item));
}

/** The lines under a register's row naming each choice of `notes`, in its own words, with a line under it for the spec owner's choice, which leaves it to the agent until they change it. */
function choiceLines(cascades: CascadesPageValue, notes: readonly FoundNote[]): string[] {
  return notes.flatMap((note) => (note.kind === "choice" ? [`  Choice on ${mentionOf(cascades, note.itemId)}: ${note.choice.replace(/\s*\n\s*/g, " ")}`, `  ${MY_CHOICE}`] : []));
}

/** "1 impact", "7 impacts". */
const counted = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** How many items are out of date in a register and how many nothing there covers, each named only while there is one. */
export function toUpdate({ outOfDate, uncovered }: RegisterWork): string[] {
  return [...(outOfDate.length > 0 ? [`${outOfDate.length} out of date`] : []), ...(uncovered.length > 0 ? [`${uncovered.length} not covered yet`] : [])];
}

/**
 * The message that asks an agent to update the registers of `lines`, as the
 * spec owner's own words to send: for each, by its module and label, how
 * many items are out of date there and how many nothing there covers, but
 * those a "done" was said with as they are, and how many findings of the
 * thread at `place` no "done" answered yet; and under it each such choice,
 * in its own words, with a line for the spec owner's choice, left to the
 * agent until they change it. It asks to update them or say why they can
 * stay as they are, to follow each choice, and to mark each register done
 * once nothing more needs changing there. Which items and findings they are,
 * the agent reads with the thread, as they are when it reads them. It holds
 * a choice to make while it names one. Both updating the front and
 * addressing what is found ask with it.
 */
export function updateRequest(cascades: CascadesPageValue, place: ThreadPlace, lines: readonly RegisterWork[]): ThreadRequest {
  let decide = false;
  const rows = lines.flatMap((line) => {
    const notes = foundNotes(cascades, place, line.notes.filter(({ answered }) => !answered));
    const findings = notes.filter(({ kind }) => kind === "finding").length;
    const parts = [...toUpdate(line), ...(findings > 0 ? [counted(findings, "open finding", "open findings")] : [])];
    const choices = choiceLines(cascades, notes);
    if (choices.length > 0) decide = true;
    const said = parts.length > 0 ? ` ${parts.join(", ")}` : choices.length > 0 ? "" : " finish the work there";
    return [`- ${frontLabel(cascades, line)}:${said}`, ...choices];
  });
  const ask = `Please update these, or say why they can stay as they are, and mark each register done once nothing more needs changing there${decide ? `. ${FOLLOW_CHOICES}` : ":"}`;
  return { text: [ask, ...rows].join("\n"), decide };
}

/** How many findings and how many choices of the thread at `place` are to address in a register, those no "done" answered yet, each named only while there is one. */
export function toAddress(cascades: CascadesPageValue, place: ThreadPlace, line: RegisterWork): string[] {
  const notes = foundNotes(cascades, place, line.notes.filter(({ answered }) => !answered));
  const choices = notes.filter(({ kind }) => kind === "choice").length;
  const findings = notes.length - choices;
  return [...(findings > 0 ? [counted(findings, "finding", "findings")] : []), ...(choices > 0 ? [counted(choices, "choice", "choices")] : [])];
}
