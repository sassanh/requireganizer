/**
 * A message too long for one WebSocket frame, split into pieces. A host's
 * platform caps each message, such as Cloudflare at 1 MiB before October 2025
 * and 32 MiB since, so a whole project export cannot always go as one frame.
 * A message that fits goes as it is: plain JSON, which starts with `{`. A
 * longer one goes as frames that each start with a mark, `+` for a piece more
 * follow and `.` for its last, so neither side mistakes a piece for a message.
 */

/**
 * The most UTF-16 code units a frame carries. UTF-8 takes at most 3 bytes for
 * each, so a frame stays under 1 MiB, the smallest cap a platform has had.
 */
export const PIECE_LENGTH = 256 * 1024;

const MORE = "+";
const LAST = ".";

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

/** The frames a message goes as: itself when it fits, otherwise its marked pieces. */
export function framesOf(wire: string, pieceLength: number = PIECE_LENGTH): string[] {
  if (pieceLength < 2) throw new RangeError("A piece takes at least two code units.");
  if (wire.length <= pieceLength) return [wire];
  const frames: string[] = [];
  let start = 0;
  while (start < wire.length) {
    let end = Math.min(start + pieceLength, wire.length);
    // A character outside the basic plane is two code units; it stays in one piece,
    // since half of it cannot be written as UTF-8.
    if (end < wire.length && isHighSurrogate(wire.charCodeAt(end - 1))) end -= 1;
    frames.push((end < wire.length ? MORE : LAST) + wire.slice(start, end));
    start = end;
  }
  return frames;
}

/**
 * The frames of a message given as parts of its text, in order, so a long
 * message is never held whole as one string: each frame is made as the parts
 * come, the same frames `framesOf` makes of the parts joined.
 */
export function* framesOfParts(parts: Iterable<string>, pieceLength: number = PIECE_LENGTH): Generator<string> {
  if (pieceLength < 2) throw new RangeError("A piece takes at least two code units.");
  let rest = "";
  let split = false;
  for (const part of parts) {
    rest += part;
    while (rest.length > pieceLength) {
      let end = pieceLength;
      // As in `framesOf`, a character outside the basic plane stays in one piece.
      if (isHighSurrogate(rest.charCodeAt(end - 1))) end -= 1;
      yield MORE + rest.slice(0, end);
      rest = rest.slice(end);
      split = true;
    }
  }
  yield split ? LAST + rest : rest;
}

/**
 * The text of a long string as a JSON string literal, quotes and all, in
 * parts, so the escaped copy of the string is never held whole beside it.
 * Each part escapes a stretch of `stretch` code units, never ending in half
 * a character, so the parts joined are `JSON.stringify(value)`.
 */
export function* jsonStringParts(value: string, stretch: number = PIECE_LENGTH): Generator<string> {
  yield '"';
  let start = 0;
  while (start < value.length) {
    let end = Math.min(start + stretch, value.length);
    if (end < value.length && isHighSurrogate(value.charCodeAt(end - 1))) end -= 1;
    yield JSON.stringify(value.slice(start, end)).slice(1, -1);
    start = end;
  }
  yield '"';
}

/** Puts the frames of one side's messages back together, in the order they came. */
export class FrameJoiner {
  private pieces: string[] = [];

  /**
   * The message a frame completes, or null while more pieces are to come.
   * Throws for a whole message among pieces, or a last piece with none before
   * it, since the two sides no longer agree on what is being said.
   */
  receive(frame: string): string | null {
    const mark = frame[0];
    if (mark === MORE) {
      this.pieces.push(frame.slice(1));
      return null;
    }
    if (mark === LAST) {
      if (this.pieces.length === 0) throw new Error("A last piece came with no piece before it.");
      this.pieces.push(frame.slice(1));
      const whole = this.pieces.join("");
      this.pieces = [];
      return whole;
    }
    if (this.pieces.length > 0) throw new Error("A whole message came between the pieces of another.");
    return frame;
  }
}
