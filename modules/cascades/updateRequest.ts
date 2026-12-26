import { counted } from "utilities";
import { mentionMarkup, standingForm } from "workflow";

import type { RegisterWork } from "./desk";
import { frontLabel, type NamedScopes, unitPlace } from "./namedScopes";

/** A request written into a thread's message box: its text, and whether it holds a choice for the spec owner to make, or leave to the agent, before it is sent. */
export interface ThreadRequest {
  text: string;
  decide: boolean;
}

/** How a request asks for each choice it names to be followed. */
const FOLLOW_CHOICES = "Follow my choice under each choice:";

/** The line under a choice in a request the spec owner sends: what follows is replaced with their own, or, left as it is, leaves the choice to the agent. */
const MY_CHOICE = "My choice: (you choose, and tell me why)";

/** A finding or a choice as a request counts or names it. */
type FoundNote = { kind: "finding" } | { kind: "choice"; itemId: string; choice: string };

/** A finding, choice or pointer open in a thread: its id and what it says. */
export interface NoteSaid {
  id: string;
  body: FoundNote | { kind: "pointer" };
}

/** The findings and choices among `open`, those open in a thread, that are to address in a register: those no "done" answered yet. */
function toAddressIn(open: readonly NoteSaid[], { notes }: RegisterWork): FoundNote[] {
  const ids = new Set(notes.flatMap(({ id, answered }) => (answered ? [] : [id])));
  return open.flatMap(({ id, body }) => (body.kind !== "pointer" && ids.has(id) ? [body] : []));
}

/** An item as a marked mention the way a text keeps it, by its id and the form its name stands alone in: its code would depend on the module it is read in. */
function mentionOf(named: NamedScopes, itemId: string): string {
  const item = unitPlace(named, itemId)?.store.namedItem(itemId);
  return mentionMarkup("", itemId, item == null ? null : standingForm(item));
}

/** The lines under a register's row naming each choice of `notes`, in its own words, with the line `myChoice` under it. */
function choiceLines(named: NamedScopes, notes: readonly FoundNote[], myChoice: string): string[] {
  return notes.flatMap((note) => (note.kind === "choice" ? [`  Choice on ${mentionOf(named, note.itemId)}: ${note.choice.replace(/\s*\n\s*/g, " ")}`, `  ${myChoice}`] : []));
}

/** How many items are out of date in a register and how many nothing there covers, each named only while there is one. */
export function toUpdate({ outOfDate, uncovered }: RegisterWork): string[] {
  return [...(outOfDate.length > 0 ? [`${outOfDate.length} out of date`] : []), ...(uncovered.length > 0 ? [`${uncovered.length} not covered yet`] : [])];
}

/** How many of the findings and how many of the choices `open` in a thread are to address in a register, those no "done" answered yet, each named only while there is one. */
export function toAddress(open: readonly NoteSaid[], line: RegisterWork): string[] {
  const notes = toAddressIn(open, line);
  const choices = notes.filter(({ kind }) => kind === "choice").length;
  const findings = notes.length - choices;
  return [...(findings > 0 ? [counted(findings, "finding", "findings")] : []), ...(choices > 0 ? [counted(choices, "choice", "choices")] : [])];
}

/**
 * The message that asks an agent to update the registers of `lines`, as the
 * spec owner's own words to send: for each, by its module and label, how
 * many items are out of date there and how many nothing there covers, but
 * those a "done" was said with as they are, and how many of the findings
 * `open` in the thread no "done" answered yet; and under it each such choice,
 * in its own words, with the line `myChoice` for the spec owner's choice:
 * unless another is given, one that leaves it to the agent until they change
 * it. It asks to update them or say why they can stay as they are, to follow
 * each choice, and to mark each register done once nothing more needs
 * changing there. Which items and findings they are, the agent reads with
 * the thread, as they are when it reads them. It holds a choice to make
 * while it names one. Both updating the front and addressing what is found
 * ask with it.
 */
export function updateRequest(named: NamedScopes, open: readonly NoteSaid[], lines: readonly RegisterWork[], myChoice = MY_CHOICE): ThreadRequest {
  let decide = false;
  const rows = lines.flatMap((line) => {
    const notes = toAddressIn(open, line);
    const findings = notes.filter(({ kind }) => kind === "finding").length;
    const parts = [...toUpdate(line), ...(findings > 0 ? [counted(findings, "open finding", "open findings")] : [])];
    const choices = choiceLines(named, notes, myChoice);
    if (choices.length > 0) decide = true;
    const said = parts.length > 0 ? ` ${parts.join(", ")}` : choices.length > 0 ? "" : " finish the work there";
    return [`- ${frontLabel(named, line)}:${said}`, ...choices];
  });
  const ask = `Please update these, or say why they can stay as they are, and mark each register done once nothing more needs changing there${decide ? `. ${FOLLOW_CHOICES}` : ":"}`;
  return { text: [ask, ...rows].join("\n"), decide };
}
