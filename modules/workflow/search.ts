/** What a search may find, as its lists show it: an item, or a module of the project. */
export interface Searched<Found> {
  found: Found;
  /** An item's code, with no module's name; null for a module. */
  code: string | null;
  /** The names it is found by. */
  names: readonly string[];
  /** What it says, as plain words; "" for a module. */
  text: string;
  /** For an item of a project with modules, where it is: by the name people read, and the name written before its code, as in "Module/CODE". */
  scope: { name: string; linkedName: string } | null;
}

/** A code in the parts a search compares: its letters, and its number without leading zeros. */
interface CodeParts {
  letters: string;
  number: string;
}

/** Something to search, made ready once for every search: in lowercase, its code in parts. */
export interface SearchEntry<Found> {
  found: Found;
  code: CodeParts | null;
  names: readonly string[];
  text: string;
  scope: { name: string; linkedName: string } | null;
}

/** A word typed to search: as written; as a code; and as a code with the name of its module in front. */
interface TypedWord {
  written: string;
  code: CodeParts | null;
  scopedCode: { scope: string; code: CodeParts } | null;
}

/**
 * How well one word typed matches, the least first: each way a code, a name
 * and a text can match. A number is matched as a whole or by its start, and a
 * code's letters all or some of them.
 */
const RANK = {
  sameNumber: 0,
  sameNumberSomeLetters: 1,
  wholeName: 1,
  codeLetters: 2,
  wordStart: 2,
  numberStart: 3,
  numberStartSomeLetters: 4,
  contained: 4,
  someCodeLetters: 5,
  lettersWithGaps: 6,
  text: 8,
} as const;

/** What a word matching the name of an item's module ranks after the same match of the item's own name. */
const SCOPE_NAME_RANK = 1;

/** The parts of a code, or of what is typed of one: letters, then digits, with "-" between them or not; null for anything else. */
function codePartsOf(written: string): CodeParts | null {
  const [, letters, number] = /^(\p{L}*)-?0*(\d*)$/u.exec(written) ?? [];
  return letters == null || number == null || (letters === "" && number === "") ? null : { letters, number };
}

export function searchEntry<Found>({ found, code, names, text, scope }: Searched<Found>): SearchEntry<Found> {
  return {
    found,
    code: code == null ? null : codePartsOf(code.toLowerCase()),
    names: [...new Set(names.map((name) => name.toLowerCase()))],
    text: text.toLowerCase(),
    scope: scope == null ? null : { name: scope.name.toLowerCase(), linkedName: scope.linkedName.toLowerCase() },
  };
}

function typedWord(written: string): TypedWord {
  const slash = written.lastIndexOf("/");
  const scopedCode = slash < 0 ? null : codePartsOf(written.slice(slash + 1));
  return { written, code: codePartsOf(written), scopedCode: scopedCode == null ? null : { scope: written.slice(0, slash), code: scopedCode } };
}

/** The best of several ranks; null when none matches. */
function best(...ranks: (number | null)[]): number | null {
  const matched = ranks.filter((rank) => rank != null);
  return matched.length === 0 ? null : Math.min(...matched);
}

/** Whether `code` has the letters typed in order, starting with its first. */
function hasLetters(code: string, typed: string): boolean {
  if (code[0] !== typed[0]) return false;
  let at = 0;
  for (const letter of code) if (letter === typed[at]) at += 1;
  return at === typed.length;
}

function codeRank(typed: CodeParts, code: CodeParts): number | null {
  const all = typed.letters === "" || typed.letters === code.letters;
  if (!all && !hasLetters(code.letters, typed.letters)) return null;
  if (typed.number === "") return all ? RANK.codeLetters : RANK.someCodeLetters;
  if (typed.number === code.number) return all ? RANK.sameNumber : RANK.sameNumberSomeLetters;
  if (code.number.startsWith(typed.number)) return all ? RANK.numberStart : RANK.numberStartSomeLetters;
  return null;
}

const isWordCharacter = (character: string | undefined): boolean => character != null && /[\p{L}\p{N}]/u.test(character);

/**
 * Whether a word of `name` has the letters typed in order from its start,
 * leaving out few: one of four to six letters typed, two of seven to nine,
 * and so on, so a letter forgotten is forgiven and little else matches.
 */
function hasLettersWithGaps(name: string, typed: string): boolean {
  const allowed = Math.floor((typed.length - 1) / 3);
  if (allowed === 0) return false;
  for (let start = name.indexOf(typed[0]!); start >= 0; start = name.indexOf(typed[0]!, start + 1)) {
    if (isWordCharacter(name[start - 1])) continue;
    let matched = 0;
    for (let at = start; at < start + typed.length + allowed && matched < typed.length && isWordCharacter(name[at]); at += 1) {
      if (name[at] === typed[matched]) matched += 1;
    }
    if (matched === typed.length) return true;
  }
  return false;
}

function nameRank(typed: string, name: string): number | null {
  if (name === typed) return RANK.wholeName;
  let at = name.indexOf(typed);
  if (at < 0) return hasLettersWithGaps(name, typed) ? RANK.lettersWithGaps : null;
  for (; at >= 0; at = name.indexOf(typed, at + 1)) if (!isWordCharacter(name[at - 1])) return RANK.wordStart;
  return RANK.contained;
}

/** How well a word matches the entry's own code, names or text; null when none of them does. */
function ownRank({ written, code, scopedCode }: TypedWord, entry: SearchEntry<unknown>): number | null {
  const inScope = scopedCode != null && entry.scope != null && (scopedCode.scope === "" ? entry.scope.linkedName === "" : nameRank(scopedCode.scope, entry.scope.name) != null);
  return best(
    entry.code == null || code == null ? null : codeRank(code, entry.code),
    entry.code == null || !inScope ? null : codeRank(scopedCode!.code, entry.code),
    ...entry.names.map((name) => nameRank(written, name)),
    entry.text.includes(written) ? RANK.text : null,
  );
}

/** How well every word matches an entry, together; null when one matches nothing of it, or all match only the name of its module. */
function wordsRank(words: readonly TypedWord[], entry: SearchEntry<unknown>): number | null {
  let total = 0;
  /** The least the total grows by for one word to match the entry itself, not only its module's name. */
  let toOwn = Number.POSITIVE_INFINITY;
  for (const word of words) {
    const own = ownRank(word, entry);
    const scopeName = entry.scope == null ? null : nameRank(word.written, entry.scope.name);
    const rank = best(own, scopeName == null ? null : scopeName + SCOPE_NAME_RANK);
    if (rank == null) return null;
    total += rank;
    if (own != null) toOwn = Math.min(toOwn, own - rank);
  }
  return Number.isFinite(toOwn) ? total + toOwn : null;
}

/**
 * What matches the words typed, the best match first: every word matches, in
 * any order and any letter case, and codes and names come before texts.
 * Among equals, what matches all that is typed as one comes first, then the
 * order of `entries` stays. Nothing typed matches nothing.
 */
export function search<Found>(typed: string, entries: readonly SearchEntry<Found>[]): Found[] {
  const written = typed.trim().toLowerCase().replace(/\s+/g, " ");
  if (written === "") return [];
  // "req 34" is read as the code "req34" too.
  const readings = [...new Set([written, written.replace(/(\p{L}) (?=\d)/gu, "$1")])].map((reading) => reading.split(" ").map(typedWord));
  return entries
    .flatMap((entry) => {
      const rank = best(...readings.map((words) => wordsRank(words, entry)));
      if (rank == null) return [];
      const asOne = best(...entry.names.map((name) => nameRank(written, name)), entry.text.includes(written) ? RANK.text : null) ?? Number.POSITIVE_INFINITY;
      return [{ found: entry.found, rank, asOne }];
    })
    .sort((one, other) => one.rank - other.rank || (one.asOne === other.asOne ? 0 : one.asOne - other.asOne))
    .map(({ found }) => found);
}
