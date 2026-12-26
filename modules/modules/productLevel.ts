import { PRODUCT_LEVEL_WORKFLOW, WORKFLOW } from "store";
import type { Workflow } from "workflow";

import { listedModules, type ModuleEntry, visibleModuleWithId } from "./registry";

/**
 * The id the product level goes by wherever a module's id would name what
 * is shown or where something is, such as the shown place or a focus. No
 * module has it.
 */
export const PRODUCT_LEVEL_ID = "product-level";

/** The label the page shows the product level by; data and agents name it by its id. */
export const PRODUCT_LEVEL_LABEL = "Product level";

/**
 * The name other modules show the product level by before the code of one
 * of its items: "/CODE", where another module's item is "Module name/CODE".
 */
export const PRODUCT_LEVEL_LINKED_NAME = "";

/** The ids of the product level and of the modules `moduleIds` names, in the order the page shows them: the product level first. */
export function scopeIdsInPageOrder(moduleIds: readonly string[]): string[] {
  return [PRODUCT_LEVEL_ID, ...moduleIds];
}

/** The workflow the product level or a module follows, by its id: the one place that choice is made. */
export function workflowOf(id: string): Workflow {
  return id === PRODUCT_LEVEL_ID ? PRODUCT_LEVEL_WORKFLOW : WORKFLOW;
}

/**
 * The name people read the product level or a module of a project by, by
 * its id, archived modules included: the one place a scope's display name is
 * chosen. Null while the project has no modules, and for an id that names
 * neither.
 */
export function scopeDisplayName(project: { modulesEnabled: boolean; modules: readonly { id: string; name: string }[] }, id: string): string | null {
  if (!project.modulesEnabled) return null;
  return id === PRODUCT_LEVEL_ID ? PRODUCT_LEVEL_LABEL : (project.modules.find((module) => module.id === id)?.name ?? null);
}

/** Whether a project, stored or live, can show what an id names: a visible module, or the product level while the project has modules turned on. */
export function isOpenable(project: { modulesEnabled: boolean; modules: readonly { id: string; name: string; archived: { at: string | null } | null }[] }, id: string): boolean {
  return id === PRODUCT_LEVEL_ID ? project.modulesEnabled : visibleModuleWithId(project, id) != null;
}

/** The product level and the modules a project can show, by their ids, each with the name people read it by, in the order the page shows them. */
export function namedScopes(project: { modulesEnabled: boolean; modules: readonly ModuleEntry[]; arrangement: readonly string[] }): { id: string; name: string | null }[] {
  return scopeIdsInPageOrder(listedModules(project).map(({ id }) => id))
    .filter((id) => isOpenable(project, id))
    .map((id) => ({ id, name: scopeDisplayName(project, id) }));
}
