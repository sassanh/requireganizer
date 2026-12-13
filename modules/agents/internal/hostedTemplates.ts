// Kept apart from templates.ts: it reads and writes a store a server holds,
// which a page keeps in its browser storage instead.
import { hostedJson, type HostedJsonStore } from "storage/persistence/hostedJson";

import { parseTemplates, type Template, type TemplatesSource } from "../templates";

const TEMPLATES_KEY = "templates";

/**
 * Templates kept in the store a host holds, such as a Durable Object's: one
 * list for every project, as a browser keeps one, and only for the host to
 * read, since it holds the providers' keys. The stored list is read before the
 * host starts, so a page never sees an empty list in its place, and a save is
 * kept in the store before the list it shows changes.
 */
export function hostedTemplates(hosted: HostedJsonStore): TemplatesSource {
  const stored = hostedJson(hosted, TEMPLATES_KEY);
  let templates: readonly Template[] = parseTemplates(stored.held);
  const listeners = new Set<() => void>();
  return {
    read: () => templates,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    save(next) {
      stored.write(next);
      templates = next;
      for (const listener of listeners) listener();
    },
  };
}
