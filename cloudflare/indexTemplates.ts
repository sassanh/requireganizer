import { parseTemplates, type Template, type TemplatesSource } from "agents/templates";
import { isRecord } from "lib/json";

/**
 * What one save of a project's templates changed: the templates it added or
 * changed, whole, and the ids of those it removed. A project's object sends
 * the index this rather than its whole list, so a save in one project keeps
 * what another project saved since this one last read the list.
 */
export interface TemplateChanges {
  put: Template[];
  remove: string[];
}

/** What changed from one list of templates to the next. */
export function templateChanges(from: readonly Template[], to: readonly Template[]): TemplateChanges {
  const before = new Map(from.map((template) => [template.id, JSON.stringify(template)] as const));
  const kept = new Set(to.map(({ id }) => id));
  return {
    put: to.filter((template) => before.get(template.id) !== JSON.stringify(template)),
    remove: from.filter(({ id }) => !kept.has(id)).map(({ id }) => id),
  };
}

/** The list with the changes made to it: a changed template keeps its place, a new one goes last. */
export function withTemplateChanges(list: readonly Template[], { put, remove }: TemplateChanges): Template[] {
  const removed = new Set(remove);
  const putById = new Map(put.map((template) => [template.id, template] as const));
  const changed = list.filter(({ id }) => !removed.has(id)).map((template) => putById.get(template.id) ?? template);
  const present = new Set(changed.map(({ id }) => id));
  return [...changed, ...put.filter(({ id }) => !present.has(id) && !removed.has(id))];
}

/** The changes a request carries; null when it carries none it can read. */
export function parseTemplateChanges(value: unknown): TemplateChanges | null {
  if (!isRecord(value) || !Array.isArray(value.put) || !Array.isArray(value.remove)) return null;
  const put = parseTemplates(value.put);
  const remove = value.remove.filter((id): id is string => typeof id === "string");
  if (put.length !== value.put.length || remove.length !== value.remove.length) return null;
  return { put, remove };
}

/** The agent templates a project's object shows, kept in the account's index, which every project of the account shares. */
export interface IndexTemplates extends TemplatesSource {
  /** Show the list the index holds now, if it changed since it was last read. */
  refresh(held: unknown): void;
}

/**
 * Templates a project's object shows from the account's index: read from it
 * as the object starts and again as each page links, and changed in it as
 * the spec owner saves them here. A save shows at once, since the host's
 * saves return nothing and cannot wait for the index; what it changed is
 * then sent to the index, which makes the same changes to the list it holds.
 * The index so keeps every template a save did not touch, such as one
 * another project saved since this one last read the list, or every one
 * when this object could not read the list as it started.
 */
export function indexTemplates(held: unknown, send: (changes: TemplateChanges) => void): IndexTemplates {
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
      const changes = templateChanges(templates, next);
      show(next);
      if (changes.put.length > 0 || changes.remove.length > 0) send(changes);
    },
    refresh(value) {
      const next = parseTemplates(value);
      if (JSON.stringify(next) !== shown) show(next);
    },
  };
}
