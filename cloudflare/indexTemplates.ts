import { parseTemplates, type Template, type TemplatesSource } from "agents/templates";

/** The agent templates a project's object shows, kept in the account's index, which every project of the account shares. */
export interface IndexTemplates extends TemplatesSource {
  /** Show the list the index holds now, if it changed since it was last read. */
  refresh(held: unknown): void;
}

/**
 * Templates a project's object shows from the account's index: read from it
 * as the object starts and again as each page links, and saved to it as the
 * spec owner saves them here. A save shows at once and is sent to the index
 * after, since the host's saves return nothing and cannot wait for it.
 */
export function indexTemplates(held: unknown, save: (templates: readonly Template[]) => void): IndexTemplates {
  let templates: readonly Template[] = parseTemplates(held);
  let shown = JSON.stringify(templates);
  const listeners = new Set<() => void>();
  const show = (next: readonly Template[]) => {
    templates = next;
    shown = JSON.stringify(next);
    for (const listener of listeners) listener();
  };
  return {
    read: () => templates,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    save(next) {
      show(next);
      save(next);
    },
    refresh(value) {
      const next = parseTemplates(value);
      if (JSON.stringify(next) !== shown) show(next);
    },
  };
}
