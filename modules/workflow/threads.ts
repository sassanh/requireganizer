import { InvalidJsonError, isRecord } from "lib/json";

import type { Signer } from "./records";

/** Who wrote a thread message: the spec owner, a model, or an agent by the id another module gives it. */
export type ThreadAuthor = Signer | { kind: "agent"; agentId: string };

export interface ThreadMessage {
  /** Names this message and no other, in every state of the project. */
  id: string;
  author: ThreadAuthor;
  text: string;
  /** When it was written; null in an export made without thread times. */
  at: string | null;
  /** The message answered with changes to items, not only words. */
  withChanges?: true;
  /** What another module says of the message, by its own keys; kept with the message and never read here. */
  annotations?: Readonly<Record<string, unknown>>;
}

/** A unit that is gone, as its threads keep it: its name and what it said when it was removed. */
export interface RemovedUnit {
  name: string;
  text: string;
}

/**
 * Messages on a register or on one unit, from the spec owner's first message
 * until they resolve it; only the spec owner resolves it. It keeps its register, and once
 * its unit is gone the unit's last name, so it stays readable from the register.
 */
export interface Thread {
  id: string;
  /** The unit it is on; null for a thread on the register itself. */
  unitId: string | null;
  register: string;
  /** The unit as it was when it was removed; null while the unit exists, and always for a thread on the register itself. */
  removedUnit: RemovedUnit | null;
  messages: ThreadMessage[];
  /** Set once the spec owner resolved it; its time is null in an export made without thread times. */
  resolution: { at: string | null } | null;
  /** What other modules keep with the thread, each under its own key; kept with it, and so in the project's history, and never read here. */
  annotations?: Readonly<Record<string, unknown>>;
}

/** A reply to a thread, as an agent gives it, with what another module says of it, kept with the message and never read here. */
export interface ThreadAnswer {
  threadId: string;
  text: string;
  annotations?: Readonly<Record<string, unknown>>;
}

/** Who wrote a message, as the spec owner reads it; an agent as `agentLabel` names it. */
export function authorLabel(author: ThreadAuthor, agentLabel: (agentId: string) => string): string {
  switch (author.kind) {
    case "person":
      return "You";
    case "model":
      return author.model;
    case "agent":
      return agentLabel(author.agentId);
  }
}

/**
 * An open thread waits for the spec owner while its last message is not
 * theirs, unless another module says whom it waits for: `said` is then true
 * for the spec owner and false for someone else, such as one who has it.
 */
export function waitsForSpecOwner(thread: Thread, said?: boolean): boolean {
  return thread.resolution == null && (said ?? thread.messages.at(-1)?.author.kind !== "person");
}

/**
 * Entries in the order threads are listed, each by its thread: open threads
 * by the time of their last message, oldest first, then resolved threads by
 * when they were resolved, latest first. Those with no time, as in an export
 * made without thread times, keep the order given, before the open threads
 * and after the resolved.
 */
export function inListOrder<Entry>(entries: readonly Entry[], threadOf: (entry: Entry) => Thread): Entry[] {
  const lastMessageAt = (entry: Entry) => threadOf(entry).messages.at(-1)?.at ?? "";
  const resolvedAt = (entry: Entry) => threadOf(entry).resolution?.at ?? "";
  return [
    ...entries.filter((entry) => threadOf(entry).resolution == null).sort((left, right) => lastMessageAt(left).localeCompare(lastMessageAt(right))),
    ...entries.filter((entry) => threadOf(entry).resolution != null).sort((left, right) => resolvedAt(right).localeCompare(resolvedAt(left))),
  ];
}

/**
 * A marked link in a text: a part of it written as a Markdown link to
 * `<scheme>:<value>`, so the text stays plain and every reader of Markdown
 * keeps it apart from the text around it; its scheme says what the value
 * names. `writtenAs` is the link's text, unescaped.
 */
export interface MarkedLink {
  start: number;
  end: number;
  writtenAs: string;
  value: string;
}

/** The one grammar of marked links: `[text](scheme:value)`, `]` and `\` escaped in the text. */
const MARKED_LINK_PATTERN = /\[((?:\\.|[^\\\]\n])*)\]\(([a-z]+):([^\s()]+)\)/g;

/** A marked link of a scheme, written as `[text](scheme:value)`. */
export function markedLink(text: string, scheme: string, value: string): string {
  return `[${text.replace(/[\\[\]]/g, "\\$&")}](${scheme}:${value})`;
}

/** Every marked link of a scheme a text holds, in order. */
export function markedLinksIn(text: string, scheme: string): MarkedLink[] {
  return [...text.matchAll(MARKED_LINK_PATTERN)].flatMap((match) =>
    match[2] === scheme ? [{ start: match.index, end: match.index + match[0].length, writtenAs: match[1]!.replace(/\\(.)/g, "$1"), value: match[3]! }] : [],
  );
}

/** The text with each marked link of a scheme replaced as `replace` gives it. */
export function replaceMarkedLinks(text: string, scheme: string, replace: (link: MarkedLink) => string): string {
  return replaceEach(text, markedLinksIn(text, scheme), replace);
}

/**
 * A marked mention in a thread message's or an item's text: a marked link
 * of the `item` scheme, naming one item, tied to it by its id, and, for an
 * item whose kind gives its name forms, the form it shows the name in after
 * a "#". A writer gives the item's code or that form of its name as the
 * link's text, to be checked against the id; a kept text holds the id and
 * the form alone.
 */
export interface Mention {
  start: number;
  end: number;
  writtenAs: string;
  itemId: string;
  /** The form of the item's name it gives, as written; null for none. */
  form: string | null;
}

const MENTION_SCHEME = "item";

/** What parts a marked mention's address: the item's id before it, the form of its name after it. */
const FORM_MARK = "#";

/** The item and the form a marked mention's address gives, after its scheme: `<id>` or `<id>#<form>`. */
export function mentionAddress(value: string): { itemId: string; form: string | null } {
  const mark = value.indexOf(FORM_MARK);
  return mark < 0 ? { itemId: value, form: null } : { itemId: value.slice(0, mark), form: value.slice(mark + FORM_MARK.length) };
}

/** A marked mention's address after its scheme: the item's id, then the form of its name it gives, if any. */
export function addressOfMention(itemId: string, form: string | null): string {
  return form == null ? itemId : `${itemId}${FORM_MARK}${form}`;
}

/** A marked mention of an item, written as `[name](item:<id>)`, or `[name](item:<id>#<form>)` for one giving a form of its name. */
export function mentionMarkup(name: string, itemId: string, form: string | null = null): string {
  return markedLink(name, MENTION_SCHEME, addressOfMention(itemId, form));
}

/** Every marked mention a text holds, in order. */
export function mentionsIn(text: string): Mention[] {
  return markedLinksIn(text, MENTION_SCHEME).map(({ value, ...link }) => ({ ...link, ...mentionAddress(value) }));
}

function replaceEach<Found extends { start: number; end: number }>(text: string, found: readonly Found[], replace: (each: Found) => string): string {
  let result = "";
  let last = 0;
  for (const each of found) {
    result += text.slice(last, each.start) + replace(each);
    last = each.end;
  }
  return result + text.slice(last);
}

/** The text with each marked mention replaced as `replace` gives it. */
export function replaceMentions(text: string, replace: (mention: Mention) => string): string {
  return replaceEach(text, mentionsIn(text), replace);
}

/**
 * A text with each marked mention by its item's id and the form it gives
 * alone, as a thread message or an item's text keeps it. The code or name a
 * writer gave is never kept, since both move; the item's is read from the id
 * each time the text shows.
 */
export function keptMentions(text: string): string {
  return replaceMentions(text, ({ itemId, form }) => mentionMarkup("", itemId, form));
}

/** A message's text as it is kept: trimmed, with each marked mention by its item's id and form alone. */
export function keptMessageText(text: string): string {
  return keptMentions(text.trim());
}

/** The item, and the form of its name, a link's address marks as mentioned; null for any other link. */
export function mentionedItem(href: string): { itemId: string; form: string | null } | null {
  const prefix = `${MENTION_SCHEME}:`;
  return href.startsWith(prefix) && href.length > prefix.length ? mentionAddress(href.slice(prefix.length)) : null;
}

/** What a file a thread message names is, as the scheme of the marked link naming it says. */
export enum FileType {
  Image = "image",
  Text = "textfile",
}

const FILE_TYPES = Object.values(FileType);

/**
 * A file in a thread message's text, an image or a text file: a marked link
 * of its type's scheme, naming the file by the address it is kept at, so the
 * text stays plain and holds where in it the file goes. The link's text is
 * what the file is called.
 */
export interface NamedFile {
  start: number;
  end: number;
  type: FileType;
  name: string;
  address: string;
}

/** A file in a thread message's text, written as `[name](image:<address>)` or `[name](textfile:<address>)`. */
export function fileMarkup(type: FileType, name: string, address: string): string {
  return markedLink(name.replace(/\s+/g, " "), type, address);
}

/** Every file a text names, in order. */
export function filesIn(text: string): NamedFile[] {
  return FILE_TYPES.flatMap((type) => markedLinksIn(text, type).map(({ writtenAs, value, ...link }) => ({ ...link, type, name: writtenAs, address: value }))).sort(
    (left, right) => left.start - right.start,
  );
}

/** The text with each file by its name alone, for where the text shows as plain words. */
export function withFileNames(text: string): string {
  return replaceEach(text, filesIn(text), ({ name }) => name);
}

/** The type and address of the file a link's address names; null for any other link. */
export function namedFile(href: string): Pick<NamedFile, "type" | "address"> | null {
  const type = FILE_TYPES.find((each) => href.startsWith(`${each}:`));
  return type == null || href.length === type.length + 1 ? null : { type, address: href.slice(type.length + 1) };
}

function author(value: unknown, label: string): ThreadAuthor {
  if (isRecord(value)) {
    if (value.kind === "person") return { kind: "person" };
    if (value.kind === "model" && typeof value.model === "string") return { kind: "model", model: value.model };
    if (value.kind === "agent" && typeof value.agentId === "string") return { kind: "agent", agentId: value.agentId };
  }
  throw new InvalidJsonError(`${label} author must be a person, a model, or an agent.`);
}

/** Threads as stored. */
export function parseThreads(value: unknown): Thread[] {
  if (value == null) return [];
  if (!Array.isArray(value)) throw new InvalidJsonError("Threads must be an array.");
  return value.map((entry, index) => {
    const label = `Thread ${index + 1}`;
    if (!isRecord(entry) || typeof entry.id !== "string" || (entry.unitId !== null && typeof entry.unitId !== "string") || typeof entry.register !== "string") {
      throw new InvalidJsonError(`${label} must have an id, a unit id or null, and a register.`);
    }
    if (!Array.isArray(entry.messages) || entry.messages.length === 0) {
      throw new InvalidJsonError(`${label} must have at least one message.`);
    }
    const resolution = entry.resolution ?? null;
    if (resolution != null && (!isRecord(resolution) || (resolution.at !== null && typeof resolution.at !== "string"))) {
      throw new InvalidJsonError(`${label} resolution must have a time or null.`);
    }
    const removedUnit = entry.removedUnit ?? null;
    if (removedUnit != null && (!isRecord(removedUnit) || typeof removedUnit.name !== "string" || typeof removedUnit.text !== "string")) {
      throw new InvalidJsonError(`${label} removed unit must have a name and a text.`);
    }
    if (removedUnit != null && entry.unitId === null) throw new InvalidJsonError(`${label} is on its register, so it has no removed unit.`);
    return {
      id: entry.id,
      unitId: entry.unitId as string | null,
      register: entry.register,
      removedUnit: removedUnit == null ? null : { name: removedUnit.name as string, text: removedUnit.text as string },
      resolution: resolution == null ? null : { at: resolution.at as string | null },
      ...(isRecord(entry.annotations) ? { annotations: entry.annotations } : {}),
      messages: entry.messages.map((message, messageIndex) => {
        const messageLabel = `${label} message ${messageIndex + 1}`;
        if (!isRecord(message) || typeof message.id !== "string" || typeof message.text !== "string" || (message.at !== null && typeof message.at !== "string")) {
          throw new InvalidJsonError(`${messageLabel} must have an id, a text, and a time or null.`);
        }
        return {
          id: message.id,
          author: author(message.author, messageLabel),
          text: message.text,
          at: message.at as string | null,
          ...(message.withChanges === true ? { withChanges: true as const } : {}),
          ...(isRecord(message.annotations) ? { annotations: message.annotations } : {}),
        };
      }),
    };
  });
}
