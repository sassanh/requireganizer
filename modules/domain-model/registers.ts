import type { OtherRegisterDefinition, RegisterKind, Workflow } from "workflow";

import { type Level, MODEL } from "./identifiers";
import { modelKinds } from "./kinds";

/** The kind of register a model is: an entry depends only on entries of its own model and of the product-wide model. */
export const MODEL_REGISTER_KIND: RegisterKind = {
  name: "domain model",
  dependencies: [{ registers: "own register", scopes: ["own scope", "product level"] }],
};

/** A model register: a module's own model, or the product-wide model. */
function modelRegister(level: Level): OtherRegisterDefinition {
  return {
    id: MODEL,
    kind: MODEL_REGISTER_KIND,
    label: level === "module" ? "Domain model" : "Product-wide domain model",
    kinds: modelKinds(level),
    signedInSet: { items: true, coveragesAndImpacts: true },
    ...(level === "module" ? { namedByModule: true } : {}),
  };
}

/** The register holding a module's own model, which Domain model gives every module. */
export const MODULE_MODEL_REGISTER: OtherRegisterDefinition = modelRegister("module");

/** The register holding the product-wide model, which Domain model gives the product level. */
export const PRODUCT_MODEL_REGISTER: OtherRegisterDefinition = modelRegister("product");

/** Which model a workflow's model register holds: a module's own or the product-wide one; null for a workflow without one. */
export function modelLevelOf(workflow: Workflow): Level | null {
  if (!workflow.isRegister(MODEL)) return null;
  return workflow.register(MODEL) === PRODUCT_MODEL_REGISTER ? "product" : "module";
}
