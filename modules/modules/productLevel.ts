import type { ModuleContent, ProjectState } from "storage";
import { createModuleStore, createProductLevelStore, type Store } from "store";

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

/** The one way the content of the product level or of a module, by its id, becomes a live store; with `inPreview`, a store of an earlier state shown in a preview. */
export function createStoreOf(id: string, content: ModuleContent, options: { inPreview?: boolean } = {}): Store {
  return id === PRODUCT_LEVEL_ID ? createProductLevelStore(content, options) : createModuleStore(content, options);
}

/** The content a state holds for an id: the product level's, or a visible module's; null for an id that names neither. */
export function contentWithId(state: Pick<ProjectState, "productLevel" | "modules">, id: string): ModuleContent | null {
  return id === PRODUCT_LEVEL_ID ? state.productLevel : (visibleModuleWithId(state, id)?.content ?? null);
}
