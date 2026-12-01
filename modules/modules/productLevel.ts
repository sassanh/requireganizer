import type { ModuleContent, ProjectState } from "storage";
import { createStore, PRODUCT_LEVEL_WORKFLOW, type Store, WORKFLOW } from "store";
import type { Workflow } from "workflow";

import { visibleModuleWithId } from "./registry";

/**
 * The id the product level goes by wherever a module's id would name what
 * is shown or where something is, such as the shown place or a focus. No
 * module has it.
 */
export const PRODUCT_LEVEL_ID = "product-level";

/** The name the page shows the product level by. */
export const PRODUCT_LEVEL_NAME = "Product level";

/**
 * The name other modules name the product level by: an item of it is
 * "/CODE" where another module's is "Module name/CODE".
 */
export const PRODUCT_LEVEL_LINKED_NAME = "";

/** The ids of the product level and of the modules `moduleIds` names, in the order the page shows them: the product level first. */
export function ownerIdsInPageOrder(moduleIds: readonly string[]): string[] {
  return [PRODUCT_LEVEL_ID, ...moduleIds];
}

/** The workflow the product level or a module follows, by its id: the one place that choice is made. */
export function workflowOf(id: string): Workflow {
  return id === PRODUCT_LEVEL_ID ? PRODUCT_LEVEL_WORKFLOW : WORKFLOW;
}

/** The one way the content of the product level or of a module, by its id, becomes a live store; with `inPreview`, a store of an earlier state shown in a preview. */
export function createStoreOf(id: string, content: ModuleContent, options: { inPreview?: boolean } = {}): Store {
  return createStore(workflowOf(id), content, options);
}

/** The content a state holds for an id: the product level's, or a visible module's; null for an id that names neither. */
export function contentWithId(state: Pick<ProjectState, "productLevel" | "modules">, id: string): ModuleContent | null {
  return id === PRODUCT_LEVEL_ID ? state.productLevel : (visibleModuleWithId(state, id)?.content ?? null);
}

/** The content a state can show for an id: a visible module's, or the product level's while the state has modules turned on; null for any other. */
export function openableContentWithId(state: Pick<ProjectState, "modulesEnabled" | "productLevel" | "modules">, id: string): ModuleContent | null {
  return id === PRODUCT_LEVEL_ID && !state.modulesEnabled ? null : contentWithId(state, id);
}
