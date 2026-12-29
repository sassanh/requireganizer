import { UserFacingError } from "lib/errors";
import type { Store } from "store";
import { isItemFingerprint, isMentionNameOf, type Item, mentionFormProblem, mentionMarkup, replaceMentions } from "workflow";

import type { OpenScope } from "../waiting";

/** What a fingerprint names, and until when, as every agent is told before its first call. */
export const FINGERPRINT_NAMING_RULE =
  "Every tool names an item by its fingerprint, which a tool's output gives with the item's code; the code is only shown. A fingerprint names the item exactly as it was read: once the item changes, is removed, moves to another scope or gets another code, a call naming it by that fingerprint is refused, and the item is read again.";

/** What a link to an item no longer in its register, or to one of an archived module, reads by, and what its fingerprint names. */
export const FINGERPRINT_LINK_RULE =
  "A removed item keeps its place and code until its removal is signed; then it leaves its register and has no code. A link (a mention, a reference, a dependency or an items field's choice) to a removed item that has left its register reads by what the item said, with a fingerprint that names it only in a change of the item that holds the link already, so sending the link back keeps it. A link to an item of a module the spec owner archived gives its code as any link does, with a fingerprint that names it in the same way only; nothing else of an archived module is read or named.";

/** How agents name items, whole. */
export const FINGERPRINT_RULE = `${FINGERPRINT_NAMING_RULE} ${FINGERPRINT_LINK_RULE}`;

/** An item an agent named, with the module or product level holding it and its place there. */
export interface FoundItem {
  id: string;
  holder: OpenScope;
  item: Item;
  register: string;
}

/** An item as an agent reads it named: as the scope read names a link to it, and by the fingerprint it goes by; null for an item the project no longer stores. */
export type AgentItemName = { shownAs: string; fingerprint: string | null };

/**
 * The items of the open project as agents name them: each by its
 * fingerprint, whichever module or the product level stores it, in its
 * register or kept after it left it. The one place a fingerprint is told from
 * an item and an item from a fingerprint.
 */
export class FingerprintIndex {
  constructor(
    /** Every module of the project that is not archived and its product level. */
    private readonly scopes: readonly OpenScope[],
    /** Its archived modules, whose items are named only where something names them already. */
    private readonly archived: readonly OpenScope[],
    /** The one a call works on, from which an item is shown. */
    private readonly reader: Store,
  ) {}

  /** An item as an agent reads it named: as `linkName` names it from the scope read, and by the fingerprint it goes by. */
  nameOf(itemId: string): AgentItemName {
    const shownAs = this.reader.linkName(itemId);
    for (const { store } of [...this.scopes, ...this.archived]) {
      const fingerprint = store.fingerprintOf(itemId);
      if (fingerprint != null) return { shownAs, fingerprint };
    }
    return { shownAs, fingerprint: null };
  }

  /** The item a fingerprint names, in its register or kept after it left it, or why it names none. */
  private stored(fingerprint: string): FoundItem | { problem: string } {
    if (!isItemFingerprint(fingerprint)) return { problem: `${fingerprint} is not a fingerprint. Name the item by the fingerprint a tool gives with its code.` };
    for (const holder of [...this.scopes, ...this.archived]) {
      const found = holder.store.itemWithFingerprint(fingerprint);
      if (found != null) return { id: found.item.id, holder, ...found };
    }
    return { problem: `no item goes by fingerprint ${fingerprint} now: it changed, was removed, moved or got another code since it was read. Read it again and name it by the fingerprint that read gives.` };
  }

  /** The item a fingerprint names, among those in the registers of what is not archived or, from `kept`, the links the item written holds already; or why it names none. */
  linked(fingerprint: string, kept: readonly string[]): FoundItem | { problem: string } {
    const found = this.stored(fingerprint);
    if ("problem" in found || kept.includes(found.id)) return found;
    if (this.archived.includes(found.holder)) return { problem: `${fingerprint} names an item of an archived module, which is named only in a change of an item that links to it already.` };
    if (found.holder.store.locate(found.id) != null) return found;
    return { problem: `${fingerprint} names a removed item that has left its register, which is named only in a change of an item that links to it already.` };
  }

  /** The item in its register a fingerprint names; refused, saying why, when it names none. */
  itemOf(fingerprint: string, label: string): FoundItem {
    const found = this.linked(fingerprint, []);
    if ("problem" in found) throw new UserFacingError(`${label}: ${found.problem}`);
    return found;
  }

  /** A text as an agent reads it: each marked mention by its item named, as `nameOf` names it, with the form of its name it gives, or as plain words for an item the project no longer stores. */
  readText(text: string): string {
    return replaceMentions(text, ({ itemId, form }) => {
      const name = this.nameOf(itemId);
      return name.fingerprint == null ? name.shownAs : mentionMarkup(name.shownAs, name.fingerprint, form);
    });
  }

  /**
   * A text an agent wrote, each marked mention by the id alone of the item
   * its fingerprint names, as `linked` finds it among `kept`, and the form of
   * its name it gives, as a text keeps it; with every problem, labeled
   * `label`: a fingerprint that names no item, which leaves its mention out,
   * a mention giving a name the item is not shown by, or a form its item
   * does not take. The store checks the form again as it checks every text.
   */
  tiedText(text: string, label: string, kept: readonly string[] = []): { text: string; problems: string[] } {
    const problems: string[] = [];
    const tied = replaceMentions(text, ({ writtenAs, itemId: fingerprint, form }) => {
      const markup = mentionMarkup(writtenAs, fingerprint, form);
      const found = this.linked(fingerprint, kept);
      if ("problem" in found) {
        problems.push(`${label}: ${found.problem}`);
        return "";
      }
      const named = this.reader.namedItem(found.id);
      const formProblem = named == null ? null : mentionFormProblem(named, form);
      if (formProblem != null) problems.push(`${label}: ${markup}: ${formProblem}`);
      const shown = named == null ? writtenAs === this.reader.linkName(found.id) : isMentionNameOf(named, writtenAs, form);
      if (writtenAs !== "" && formProblem == null && !shown) {
        problems.push(`${label}: ${markup} gives ${writtenAs}, which the item its fingerprint names is not shown by. Give its code as a tool shows it, or its name in the form the mention gives.`);
      }
      return mentionMarkup("", found.id, form);
    });
    return { text: tied, problems };
  }
}
