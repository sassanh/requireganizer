import { PRODUCT_LEVEL_WORKFLOW, WORKFLOW } from "store";
import type { Workflow } from "workflow";

import { visibleModuleWithId } from "./registry";

/**
 * The id the product level goes by wherever a module's id would name what
 * is shown or where something is, such as the shown place or a focus. No
 * module has it.
 */
export const PRODUCT_LEVEL_ID = "product-level";

/** The name the page shows the product level by, and agents name it by. */
export const PRODUCT_LEVEL_NAME = "Product level";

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

/** Whether a project, stored or live, can show what an id names: a visible module, or the product level while the project has modules turned on. */
export function isOpenable(project: { modulesEnabled: boolean; modules: readonly { id: string; name: string; archivedAt: string | null }[] }, id: string): boolean {
  return id === PRODUCT_LEVEL_ID ? project.modulesEnabled : visibleModuleWithId(project, id) != null;
}
