"use client";

import type { Instance } from "mobx-state-tree";
import { createContext, useContext } from "react";

import { MODEL_EXAMPLES, MODULE_MODEL_REGISTER, PRODUCT_MODEL_REGISTER } from "domain-model";
import { REQUIREMENTS_ENGINEERING_STAGES } from "requirements-engineering";
import type { ModuleContent } from "storage";
import { TEST_DESIGN_STAGES } from "test-design";
import { Workflow, workflowModuleModel } from "workflow";

import { KIND_EXAMPLES } from "./examples";

/** The workflow every module of a project follows: its own domain model beside the chain, then its chain of stages. */
export const WORKFLOW = new Workflow({
  registers: [MODULE_MODEL_REGISTER, ...REQUIREMENTS_ENGINEERING_STAGES, ...TEST_DESIGN_STAGES],
  examples: { ...KIND_EXAMPLES, ...MODEL_EXAMPLES },
});

/**
 * The workflow of the product level: exactly the registers modules give for
 * the whole product, each module's after those of the modules listed before
 * it, with the examples of their kinds. Domain model gives the product-wide
 * model.
 */
export const PRODUCT_LEVEL_WORKFLOW = new Workflow({ registers: [PRODUCT_MODEL_REGISTER], examples: MODEL_EXAMPLES });

/** The models built so far, one per workflow. */
const storeModels = new WeakMap<Workflow, ReturnType<typeof buildStoreModel>>();

function buildStoreModel(workflow: Workflow) {
  return workflowModuleModel(workflow)
    .named("Store")
    .views(() => ({
      get workflow(): Workflow {
        return workflow;
      },
      registerLabel(register: string): string {
        return workflow.register(register).label;
      },
    }));
}

/** The model of what follows `workflow`, such as a module or the product level, built once per workflow. */
export function storeModelOf(workflow: Workflow): ReturnType<typeof buildStoreModel> {
  const built = storeModels.get(workflow) ?? buildStoreModel(workflow);
  storeModels.set(workflow, built);
  return built;
}

export const Store = storeModelOf(WORKFLOW);

export type Store = Instance<typeof Store>;

/** The one way content, read by `parseProject`, becomes a live store following `workflow`; with `inPreview`, a store of an earlier state shown in a preview. */
export function createStore(workflow: Workflow, content: ModuleContent, { inPreview = false }: { inPreview?: boolean } = {}): Store {
  const store = storeModelOf(workflow).create(content);
  if (inPreview) store.markInPreview();
  return store;
}

export const storeContext = createContext<Store>(null!);
export const useStore = () => useContext(storeContext);
