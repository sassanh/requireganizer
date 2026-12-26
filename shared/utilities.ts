/** The characters an id is written in: digits and letters of either case. */
const ID_ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/** How many characters an id has: about 71 random bits, so that two ids of a project all but never meet. */
export const ID_LENGTH = 12;

/** The largest byte that maps onto the alphabet evenly; larger ones are drawn again, so every character is as likely. */
const EVEN_BYTES = 256 - (256 % ID_ALPHABET.length);

/** A new random id of `ID_LENGTH` letters and digits, for anything a project keeps: an item, a thread, a message, a module and the rest. */
export function newId(): string {
  let id = "";
  while (id.length < ID_LENGTH) {
    for (const byte of crypto.getRandomValues(new Uint8Array(ID_LENGTH * 2))) {
      if (byte >= EVEN_BYTES) continue;
      id += ID_ALPHABET[byte % ID_ALPHABET.length];
      if (id.length === ID_LENGTH) break;
    }
  }
  return id;
}

export type ArrayElement<A> = A extends readonly (infer T)[] ? T : never;

export function assertUnreachable(
  _: never,
  message = "Didn't expect to get here",
): never {
  throw new Error(message);
}

export function isEnumMember<E>(
  value: unknown,
  enumArg: Record<string | number | symbol, E>,
): value is E {
  return (Object.values(enumArg) as unknown[]).includes(value);
}

/** A count with what it counts: "1 impact", "7 impacts". */
export const counted = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

/** A text with its first letter capitalized, for where it begins a sentence or a label. */
export function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
