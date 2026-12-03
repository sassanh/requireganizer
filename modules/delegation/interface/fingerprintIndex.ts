import { UserFacingError } from "lib/errors";
import type { Store } from "store";
import { goneItemFingerprint, isItemFingerprint, isMentionNameOf, type Item, mentionMarkup, replaceMentions } from "workflow";

import type { ProjectModule } from "../waiting";

/** How agents name items, as every tool that names one tells them. */
export const FINGERPRINT_RULE =
  "Every tool names an item by its fingerprint, which a tool's output gives with the item's code; the code is only shown. A fingerprint names the item exactly as it was read: once the item changes or moves, a call naming it by that fingerprint is refused, and the item is read again. Removal changes no fingerprint: where a removed item may not be named, the call refuses it as removed. A link to an item that is gone, a mention, a reference, a dependency or an items field's choice, reads by what the item said, with a fingerprint that names it only in a change of the item that holds the link already, so sending the link back keeps it.";

/** An item an agent named, with the module or product level holding it and its place there. */
export interface FoundItem {
  id: string;
  holder: ProjectModule;
  item: Item;
  register: string;
}

/** An item as an agent reads it named: as the scope read names a link to it, and by the fingerprint it goes by. */
export type AgentItemName = { shownAs: string; fingerprint: string };

/**
 * The items of the open project as agents name them: each by its
 * fingerprint, whichever module or the product level holds it, and an item
 * that is gone by the fingerprint of a gone item. The one place a
 * fingerprint is told from an item and an item from a fingerprint.
 */
export class FingerprintIndex {
  constructor(
    /** Every module of the project and its product level. */
    private readonly scopes: readonly ProjectModule[],
    /** The one a call works on, from which an item is shown. */
    private readonly reader: Store,
  ) {}

  /** The module or product level holding an item; null for an item none holds. */
  holderOf(itemId: string): ProjectModule | null {
    return this.scopes.find(({ store }) => store.locate(itemId) != null) ?? null;
  }

  /** An item as an agent reads it named, there or gone: as `linkName` names it from the scope read, and by the fingerprint it goes by. */
  nameOf(itemId: string): AgentItemName {
    const shownAs = this.reader.linkName(itemId);
    for (const { store } of this.scopes) {
      const fingerprint = store.fingerprintOf(itemId);
      if (fingerprint != null) return { shownAs, fingerprint };
    }
    return { shownAs, fingerprint: goneItemFingerprint(itemId) };
  }

  /** The item that is there a fingerprint names, or why it names none. */
  private lookUp(fingerprint: string): FoundItem | { problem: string } {
    if (!isItemFingerprint(fingerprint)) return { problem: `${fingerprint} is not a fingerprint. Name the item by the fingerprint a tool gives with its code.` };
    for (const holder of this.scopes) {
      const found = holder.store.itemWithFingerprint(fingerprint);
      if (found != null) return { id: found.item.id, holder, ...found };
    }
    return {
      problem: `no item goes by fingerprint ${fingerprint} now: it changed or moved since it was read, or it is gone, and a gone item is named only in a change of the item that links to it already. Read it again and name it by the fingerprint that read gives.`,
    };
  }

  /** The item that is there a fingerprint names; refused, saying why, when it names none. */
  itemOf(fingerprint: string, label: string): FoundItem {
    const found = this.lookUp(fingerprint);
    if ("problem" in found) throw new UserFacingError(`${label}: ${found.problem}`);
    return found;
  }

  /** The item a link an agent wrote names by its fingerprint: one that is there, or one that is gone among `kept`, the links the item written holds already; or why it names none. */
  private linked(fingerprint: string, kept: readonly string[]): { id: string } | { problem: string } {
    const gone = kept.find((id) => this.holderOf(id) == null && goneItemFingerprint(id) === fingerprint);
    return gone == null ? this.lookUp(fingerprint) : { id: gone };
  }

  /** The id of the item a link an agent wrote names, as `linked` finds it; refused, saying why, when it names none. */
  linkOf(fingerprint: string, label: string, kept: readonly string[]): string {
    const found = this.linked(fingerprint, kept);
    if ("problem" in found) throw new UserFacingError(`${label}: ${found.problem}`);
    return found.id;
  }

  /** A text as an agent reads it: each marked mention by its item named, as `nameOf` names it. */
  readText(text: string): string {
    return replaceMentions(text, ({ itemId }) => {
      const name = this.nameOf(itemId);
      return mentionMarkup(name.shownAs, name.fingerprint);
    });
  }

  /**
   * A text an agent wrote, each marked mention by the id alone of the item
   * its fingerprint names, as `linked` finds it among `kept`, as a text
   * keeps it. Refused, naming every problem, when a fingerprint names no
   * item, or a mention gives a name the item is not shown by.
   */
  writtenText(text: string, label: string, kept: readonly string[] = []): string {
    const problems: string[] = [];
    const tied = replaceMentions(text, ({ writtenAs, itemId: fingerprint }) => {
      const found = this.linked(fingerprint, kept);
      if ("problem" in found) {
        problems.push(`${label}: ${found.problem}`);
        return "";
      }
      const named = this.reader.namedItem(found.id);
      const shown = named == null ? writtenAs === this.reader.linkName(found.id) : isMentionNameOf(named, writtenAs);
      if (writtenAs !== "" && !shown) {
        problems.push(`${label}: ${mentionMarkup(writtenAs, fingerprint)} gives ${writtenAs}, which the item its fingerprint names is not shown by. Give its code as a tool shows it, or its name.`);
      }
      return mentionMarkup("", found.id);
    });
    if (problems.length > 0) throw new UserFacingError(problems.join("\n"));
    return tied;
  }
}
