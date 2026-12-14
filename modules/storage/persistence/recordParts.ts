import { isRecord } from "lib/json";

/**
 * How a record value is kept in parts: its top-level entries in the order it
 * holds them, with, for each entry that is a list of objects each with an id
 * of its own, those ids in its order. A value that is not an object is kept
 * whole, in one part.
 */
export type PartsHead = { whole: true } | { keys: string[]; lists: Record<string, string[]> };

/** A record value in parts: the head, and each part by its key, the value it holds as it was given. */
export interface RecordParts {
  head: PartsHead;
  parts: Map<string, unknown>;
}

/** The key of the head among a value's parts. */
export const HEAD_PART = "";

/** The key of the part holding a value kept whole. */
const WHOLE_PART = "[]";

const entryPart = (key: string): string => JSON.stringify([key]);
const listedPart = (key: string, id: string): string => JSON.stringify([key, id]);

/** The ids of a list whose every element is an object with an id of its own, none twice; null for any other value. */
function idsOf(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const ids = value.map((element) => (isRecord(element) && typeof element.id === "string" ? element.id : null));
  if (ids.some((id) => id == null)) return null;
  return new Set(ids).size === ids.length ? (ids as string[]) : null;
}

/**
 * A record value in parts. Storage reads nothing of what a value means:
 * an object's entries are parts, and a list of objects with ids is a part
 * for each of them, so a change to one thread's cascade or one history step
 * leaves the others as stored. Each part is the very value given, so one
 * kept by the value it was stored from can be recognised as unchanged.
 */
export function partsOf(value: unknown): RecordParts {
  const parts = new Map<string, unknown>();
  if (!isRecord(value)) {
    parts.set(WHOLE_PART, value);
    return { head: { whole: true }, parts };
  }
  // An entry JSON leaves out is left out here too.
  const keys = Object.keys(value).filter((key) => value[key] !== undefined);
  const lists: Record<string, string[]> = {};
  for (const key of keys) {
    const entry = value[key];
    const ids = idsOf(entry);
    if (ids == null) {
      parts.set(entryPart(key), entry);
      continue;
    }
    lists[key] = ids;
    (entry as unknown[]).forEach((element, index) => parts.set(listedPart(key, ids[index]!), element));
  }
  return { head: { keys, lists }, parts };
}

/** Whether a stored head is one `partsOf` gives. */
export function isPartsHead(value: unknown): value is PartsHead {
  if (!isRecord(value)) return false;
  if (value.whole === true) return true;
  const textList = (entry: unknown): entry is string[] => Array.isArray(entry) && entry.every((text) => typeof text === "string");
  return textList(value.keys) && isRecord(value.lists) && Object.values(value.lists).every(textList);
}

/** The value a head and its parts put together; throws when a part the head names is missing. */
export function joinParts(head: PartsHead, parts: ReadonlyMap<string, unknown>): unknown {
  const part = (key: string): unknown => {
    if (!parts.has(key)) throw new Error(`A record value's part ${key} is missing.`);
    return parts.get(key);
  };
  if ("whole" in head) return part(WHOLE_PART);
  return Object.fromEntries(
    head.keys.map((key) => [key, Object.hasOwn(head.lists, key) ? head.lists[key]!.map((id) => part(listedPart(key, id))) : part(entryPart(key))]),
  );
}
