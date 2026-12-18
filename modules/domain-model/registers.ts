import { DependableRegisters, DependencyScope, type RegisterDefinition, type RegisterKind, ScopeLevel } from "workflow";

import { MODEL } from "./identifiers";
import { modelKinds } from "./kinds";

/** The register kind of a model: an entry depends only on entries of its own model and of the models of the scopes its items may depend on. */
export const MODEL_REGISTER_KIND: RegisterKind = {
  name: "domain model",
  dependencies: [{ registers: DependableRegisters.OwnRegisterKind, scopes: [DependencyScope.OwnScope, DependencyScope.ProductLevel, DependencyScope.ScopeItMayDependOn] }],
};

/** A model register: a module's own model, or the product-wide model. */
function modelRegister(level: ScopeLevel): RegisterDefinition {
  return {
    id: MODEL,
    registerKind: MODEL_REGISTER_KIND,
    label: level === ScopeLevel.Module ? "Domain model" : "Product-wide domain model",
    kinds: modelKinds(level),
    signedInSet: { items: true, coveragesAndImpacts: true },
    ...(level === ScopeLevel.Module ? { namedByModule: true } : {}),
  };
}

/** The register holding a module's own model, which Domain model gives every module. */
export const MODULE_MODEL_REGISTER: RegisterDefinition = modelRegister(ScopeLevel.Module);

/** The register holding the product-wide model, which Domain model gives the product level. */
export const PRODUCT_MODEL_REGISTER: RegisterDefinition = modelRegister(ScopeLevel.Product);
