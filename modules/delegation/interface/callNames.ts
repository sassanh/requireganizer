import { UserFacingError } from "lib/errors";
import { mentionAddress, mentionMarkup, replaceMarkedLinks } from "workflow";

import type { FingerprintIndex } from "./fingerprintIndex";

/** The scheme of a marked link naming an item a call adds: `[](change:N)`, or `[](change:N#<form>)` giving a form of its name. */
const ADDED_SCHEME = "change";

/** A link naming an item a call adds: "change:N". */
const ADDED_LINK = /^change:(.*)$/;

/**
 * Where a reference to an item a call adds is written, which decides how
 * it is written: a link, such as a reference, a dependency or an items
 * field's choice, as "change:N"; a marked mention in a text as
 * `[](change:N)`; and a unit the call points to by its `change` field.
 */
type AddedForm = "link" | "text" | "unit";

/** A reference to an added item as `form` writes it, with `place` as the agent gave it. */
function written(form: AddedForm, place: string): string {
  switch (form) {
    case "link":
      return `"change:${place}"`;
    case "text":
      return `[](change:${place})`;
    case "unit":
      return `"change": ${place}`;
  }
}

/**
 * How one call of an agent's names items: an item that exists by its
 * fingerprint, as the project's `FingerprintIndex` finds it, and an item the
 * call adds by the place of its change among the call's changes, counting
 * from 1. Each name that names no item is noted with where it sits, so the
 * call is refused once, with every problem.
 */
export class CallNames {
  private readonly noted: string[] = [];

  constructor(
    private readonly fingerprints: FingerprintIndex,
    /** For each change of the call, by its place, the id the item it adds gets, or null for a change that adds none. */
    private readonly adds: readonly (string | null)[],
    /** For a call that sends no changes, such as a reply: why it adds no item and what to do instead. */
    private readonly sendsNoChanges: string | null = null,
  ) {}

  /** The id of the item the change at `place` adds; null, noted at `where`, when it adds none. */
  private added(place: number | null, given: string, where: string, form: AddedForm): string | null {
    const id = place == null || place < 1 ? undefined : this.adds[place - 1];
    if (id != null) return id;
    const reference = written(form, given);
    if (this.sendsNoChanges != null) {
      this.noted.push(`${where}: ${reference} names an item this call adds, but ${this.sendsNoChanges}`);
      return null;
    }
    const why = place == null ? "is not the place of a change" : id === null ? "names a change that adds no item" : "names no change of this call";
    this.noted.push(`${where}: ${reference} ${why}. Write ${written(form, "N")}, N being the place among this call's changes, counting from 1, of the change that adds the item.`);
    return null;
  }

  /** The place a link or a marked mention gives, written in digits; null for anything else. */
  private static placeIn(given: string): number | null {
    return /^\d+$/.test(given) ? Number(given) : null;
  }

  /** The id of the item a link names: "change:N", the item the call adds, or a fingerprint, as `FingerprintIndex.linked` finds it among `kept`; null, noted, when it names none. */
  link(link: string, where: string, kept: readonly string[]): string | null {
    const byChange = ADDED_LINK.exec(link.trim());
    if (byChange != null) return this.added(CallNames.placeIn(byChange[1]!), byChange[1]!, where, "link");
    const found = this.fingerprints.linked(link, kept);
    if (!("problem" in found)) return found.id;
    this.noted.push(`${where}: ${found.problem}`);
    return null;
  }

  /** The id of the item a unit the call points to names by its `change` field, which only an integer gives; null, noted, when it names none. */
  unit(change: unknown, where: string): string | null {
    return this.added(typeof change === "number" && Number.isInteger(change) ? change : null, JSON.stringify(change) ?? String(change), where, "unit");
  }

  /** A text with each marked mention by its item's id alone, of an item that exists, as `FingerprintIndex.tiedText` ties it, or of an item the call adds, `[](change:N)`; each problem noted, and its mention left out. */
  text(text: string, where: string, kept: readonly string[] = []): string {
    const tied = this.fingerprints.tiedText(text, where, kept);
    this.noted.push(...tied.problems);
    return replaceMarkedLinks(tied.text, ADDED_SCHEME, ({ value }) => {
      const { itemId: given, form } = mentionAddress(value);
      const id = this.added(CallNames.placeIn(given), given, where, "text");
      return id == null ? "" : mentionMarkup("", id, form);
    });
  }

  /** Refuse the call, naming each of `others`, its other problems, and every name noted that names no item; nothing when there is none. */
  refuse(others: readonly string[] = []): void {
    const problems = [...others, ...this.noted];
    if (problems.length > 0) throw new UserFacingError(problems.join("\n"));
  }
}
