"use client";

import type { Instance, SnapshotIn } from "mobx-state-tree";
import { createContext, useContext } from "react";

import { MODEL_EXAMPLES, MODULE_MODEL_STAGE, PRODUCT_MODEL_STAGE } from "domain-model";
import { REQUIREMENTS_ENGINEERING_STAGES } from "requirements-engineering";
import type { ModuleContent } from "storage";
import { TEST_DESIGN_STAGES } from "test-design";
import { Workflow, workflowModuleModel } from "workflow";

import { KIND_EXAMPLES } from "./examples";

/** The workflow every module of a project follows: its own domain model beside the chain, then its chain of stages. */
export const WORKFLOW = new Workflow({
  stages: [MODULE_MODEL_STAGE, ...REQUIREMENTS_ENGINEERING_STAGES, ...TEST_DESIGN_STAGES],
  examples: { ...KIND_EXAMPLES, ...MODEL_EXAMPLES },
});

/**
 * The workflow of the product level: the stages modules give for the whole
 * product, each module's after those of the modules listed before it, with
 * the examples of their kinds. Domain model gives the product-wide model.
 */
export const PRODUCT_LEVEL_WORKFLOW = new Workflow({ stages: [PRODUCT_MODEL_STAGE], examples: MODEL_EXAMPLES });

/** The model of what follows `workflow`: a module, or the product level. */
function storeModel(workflow: Workflow) {
  return workflowModuleModel(workflow)
    .named("Store")
    .views(() => ({
      get workflow(): Workflow {
        return workflow;
      },
      stageLabel(stage: string): string {
        return workflow.stage(stage).label;
      },
    }));
}

export const Store = storeModel(WORKFLOW);

export type Store = Instance<typeof Store>;

const ProductLevelStore = storeModel(PRODUCT_LEVEL_WORKFLOW);

/** The one way a module's content, read by `parseProject`, becomes a live store; with `inPreview`, a store of an earlier state shown in a preview. */
export function createModuleStore(content: ModuleContent, { inPreview = false }: { inPreview?: boolean } = {}): Store {
  const store = Store.create(content as unknown as SnapshotIn<typeof Store>);
  if (inPreview) store.markInPreview();
  return store;
}

/** The one way the product level's content becomes a live store, following the product level's workflow; with `inPreview`, a store of an earlier state shown in a preview. */
export function createProductLevelStore(content: ModuleContent, { inPreview = false }: { inPreview?: boolean } = {}): Store {
  const store: Store = ProductLevelStore.create(content as unknown as SnapshotIn<typeof ProductLevelStore>);
  if (inPreview) store.markInPreview();
  return store;
}

export const storeContext = createContext<Store>(null!);
export const useStore = () => useContext(storeContext);
