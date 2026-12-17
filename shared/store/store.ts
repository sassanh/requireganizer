"use client";

import type { Instance } from "mobx-state-tree";
import { createContext, useContext } from "react";

import { MODEL_EXAMPLES, MODULE_MODEL_REGISTER, PRODUCT_MODEL_REGISTER } from "domain-model";
import { MODULE_DEPENDED_ON_WORDS, MODULE_DEPENDENCIES_REGISTER, MODULE_DEPENDENCY_EXAMPLES } from "modules/dependencies";
import { REQUIREMENTS_ENGINEERING_STAGES } from "requirements-engineering";
import { TEST_DESIGN_STAGES } from "test-design";
import { Workflow, workflowModuleModel } from "workflow";

import { KIND_EXAMPLES } from "./examples";

/** The workflow every module of a project follows: its own domain model and its module dependencies beside the chain, then its chain of stages. */
export const WORKFLOW = new Workflow({
  registers: [MODULE_MODEL_REGISTER, MODULE_DEPENDENCIES_REGISTER, ...REQUIREMENTS_ENGINEERING_STAGES, ...TEST_DESIGN_STAGES],
  examples: { ...KIND_EXAMPLES, ...MODEL_EXAMPLES, ...MODULE_DEPENDENCY_EXAMPLES },
  scopeItMayDependOnWords: MODULE_DEPENDED_ON_WORDS,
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

export const storeContext = createContext<Store>(null!);
export const useStore = () => useContext(storeContext);
