/**
 * The one way Requireganizer writes a project as JSON: keys sorted by UTF-16
 * code unit, two spaces of indent and a closing newline. Equal values always
 * have equal bytes, whatever order their keys were inserted in, so the file,
 * every export and every piece change only where the project changed.
 *
 * It writes the text itself rather than sorting an object for
 * `JSON.stringify`, since objects list keys that look like integers first.
 */
export function serializeCanonical(value: unknown): string {
  const text = newText();
  const now: WriteEntry = (entry, indent, into) => write(entry, indent, into, now);
  write(value, "", text, now);
  return `${joined(text)}\n`;
}

/** How long a write in slices keeps the thread before letting other work run. */
const SLICE_MS = 8;

/**
 * The same text as `serializeCanonical`, written a slice at a time: between
 * slices other work runs, so writing a large project never holds up a
 * request for more than one slice.
 */
export async function serializeCanonicalInSlices(value: unknown): Promise<string> {
  const text = newText();
  // Each entry of a list is written later, into the part of the text kept for it.
  const later: (() => void)[] = [];
  const inSlices: WriteEntry = (entry, indent, into) => {
    const part = newText();
    keepPlace(into, part);
    later.push(() => write(entry, indent, part, inSlices));
  };
  write(value, "", text, inSlices);
  let sliceStart = performance.now();
  for (let next = 0; next < later.length; next += 1) {
    later[next]!();
    if (performance.now() - sliceStart < SLICE_MS) continue;
    await new Promise((resolve) => setTimeout(resolve, 0));
    sliceStart = performance.now();
  }
  return `${joined(text)}\n`;
}

/**
 * Text written so far: whole runs of it, with the parts kept for what is
 * written later in place, and the pieces of the run being written. A project
 * is written a few characters at a time, and a list of every one of those
 * pieces takes several times the memory of the text, more than a Durable
 * Object has for a large project; each run of about `RUN_LENGTH` is joined
 * into one string as it is done, which takes little beside the text itself.
 */
interface Text {
  runs: (string | Text)[];
  pieces: string[];
  length: number;
}

/** How long a run of text grows before its pieces are joined. */
const RUN_LENGTH = 1 << 16;

function newText(): Text {
  return { runs: [], pieces: [], length: 0 };
}

function endRun(text: Text): void {
  if (text.pieces.length === 0) return;
  text.runs.push(text.pieces.join(""));
  text.pieces = [];
  text.length = 0;
}

/** Add to the text. */
function push(text: Text, piece: string): void {
  text.pieces.push(piece);
  text.length += piece.length;
  if (text.length >= RUN_LENGTH) endRun(text);
}

/** Keep the place of a part written later. */
function keepPlace(text: Text, part: Text): void {
  endRun(text);
  text.runs.push(part);
}

function joined(text: Text): string {
  endRun(text);
  return text.runs.map((part) => (typeof part === "string" ? part : joined(part))).join("");
}

/** Write an entry of a list into `text`, at `indent`. */
type WriteEntry = (value: unknown, indent: string, text: Text) => void;

/** Write `value` into `text`, handing each entry of a list to `entry`, which writes it now or keeps its place to write it later. */
function write(value: unknown, indent: string, text: Text, entry: WriteEntry): void {
  if (value === null || typeof value !== "object") {
    push(text, JSON.stringify(value) ?? "null");
    return;
  }
  const inner = `${indent}  `;
  if (Array.isArray(value)) {
    if (value.length === 0) {
      push(text, "[]");
      return;
    }
    push(text, "[\n");
    for (let index = 0; index < value.length; index += 1) {
      push(text, index === 0 ? inner : `,\n${inner}`);
      entry(value[index] ?? null, inner, text);
    }
    push(text, `\n${indent}]`);
    return;
  }
  const keys = Object.keys(value)
    .filter((key) => (value as Record<string, unknown>)[key] !== undefined)
    .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  if (keys.length === 0) {
    push(text, "{}");
    return;
  }
  push(text, "{\n");
  for (let index = 0; index < keys.length; index += 1) {
    push(text, `${index === 0 ? "" : ",\n"}${inner}${JSON.stringify(keys[index])}: `);
    write((value as Record<string, unknown>)[keys[index]!], inner, text, entry);
  }
  push(text, `\n${indent}}`);
}
