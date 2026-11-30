import type { StageDefinition, Workflow } from "workflow";

import { type Level, MODEL } from "./identifiers";
import { modelKinds } from "./kinds";

/**
 * A model stage: it builds on no stage and no stage builds on it, every
 * stage of its module may depend on its entries, and it is complete even
 * while it holds none.
 */
function modelStage(level: Level): StageDefinition {
  return {
    id: MODEL,
    label: level === "module" ? "Domain model" : "Product-wide domain model",
    buildsOn: [],
    kinds: modelKinds(level),
    signedInSet: { items: true, coveragesAndImpacts: true },
    everyStageMayDependOn: true,
    completeWhileEmpty: true,
    ...(level === "module" ? { keptFromOtherModules: true, namedByModule: true } : {}),
  };
}

/** The stage holding a module's own model, which Domain model gives every module. */
export const MODULE_MODEL_STAGE: StageDefinition = modelStage("module");

/** The stage holding the product-wide model, which Domain model gives the product level. */
export const PRODUCT_MODEL_STAGE: StageDefinition = modelStage("product");

/** Which model a workflow's model stage holds: a module's own or the product-wide one; null for a workflow without one. */
export function modelLevelOf(workflow: Workflow): Level | null {
  if (!workflow.isStage(MODEL)) return null;
  return workflow.stage(MODEL) === PRODUCT_MODEL_STAGE ? "product" : "module";
}
