import { type Item, type ItemContent, type ItemKindDefinition, type KindExamples, type ScopeDependencies, type ModuleReader, type RegisterDefinition, type RegisterKind, type Scope, textValue } from "workflow";

/** The register of a module holding its module dependencies. */
export const MODULE_DEPENDENCIES = "module-dependencies";

/** The kind of item stating that its module depends on one other module. */
export const MODULE_DEPENDENCY = "module-dependency";

/** The field of a module dependency holding the module it names. */
const MODULE = "module";

/** The register kind of a module's module dependencies: they depend on no item, since each names a module, not an item. */
const MODULE_DEPENDENCIES_REGISTER_KIND: RegisterKind = {
  name: "register of module dependencies",
  dependencies: [],
};

/** The module a module dependency names, by id; "" for none. */
const namedModule = (content: ItemContent): string => textValue(content[MODULE]);

/**
 * Whether the module `from` depends on the module `target`, directly or
 * through the module dependencies of other modules, counting each that is
 * not removed, those of archived modules among them.
 */
function reaches(from: ModuleReader, target: string, seen: Set<string> = new Set()): boolean {
  if (from.id === target) return true;
  if (from.id == null || seen.has(from.id)) return false;
  seen.add(from.id);
  return from.itemsOf(MODULE_DEPENDENCY).some((dependency) => {
    const next = from.heldModules.find(({ id }) => id === namedModule(dependency.content));
    return next != null && reaches(next, target, seen);
  });
}

const MODULE_DEPENDENCY_KIND: ItemKindDefinition = {
  kind: MODULE_DEPENDENCY,
  label: "Module dependency",
  plural: "Module dependencies",
  code: "DEP",
  question: "Which other module does this module depend on, so that its items may depend on that module's items?",
  rules: [
    "It names a module other than its own, and none that another module dependency of its module names.",
    "It never makes its module depend on itself through the module dependencies of other modules.",
    "A module's items depend on another module's items only while a module dependency of their own module names that module, and then count as depending on that module dependency too.",
  ],
  fields: [
    {
      name: MODULE,
      label: "Module",
      description: "The other module this module depends on.",
      type: "module",
      required: true,
      offered: ({ module }) => ({
        values: module.modules.flatMap(({ id }) => (id == null || id === module.id ? [] : [id])),
        rule: "it names a module other than its own.",
      }),
    },
  ],
  display: (parts) => parts.text(MODULE),
  check(content, module, itemId) {
    const named = namedModule(content);
    const problems: string[] = [];
    if (module.itemsOf(MODULE_DEPENDENCY).some(({ id, content: other }) => id !== itemId && namedModule(other) === named)) {
      problems.push("Another module dependency of this module names the same module.");
    }
    const on = module.heldModules.find(({ id }) => id === named);
    if (module.id != null && on != null && on.id !== module.id && reaches(on, module.id)) {
      problems.push("The module it names depends on this module, directly or through other modules, so this module cannot depend on it.");
    }
    return problems;
  },
};

/** The register Modules gives every module: its module dependencies, beside its chain of stages. */
export const MODULE_DEPENDENCIES_REGISTER: RegisterDefinition = {
  id: MODULE_DEPENDENCIES,
  registerKind: MODULE_DEPENDENCIES_REGISTER_KIND,
  label: "Module dependencies",
  kinds: [MODULE_DEPENDENCY_KIND],
  signedInSet: { items: true, coveragesAndImpacts: true },
};

/** The examples published with the module dependency kind's rules. */
export const MODULE_DEPENDENCY_EXAMPLES: Readonly<Record<string, KindExamples>> = {
  [MODULE_DEPENDENCY]: {
    good: { text: "Catalog", details: "A module dependency of the module Lending, whose items may then depend on the items of Catalog." },
    traps: [
      {
        kind: MODULE_DEPENDENCY,
        text: "Members",
        why: "This names Members, which Catalog depends on: Lending depends only on the modules its own module dependencies name, so it needs a module dependency naming Members to rely on it.",
      },
    ],
  },
};

/**
 * The module dependencies each module stores, removed ones it still keeps
 * included, found once for each set of items the module stores. Their
 * content and whether they are removed are read as they are now, so a
 * change to one is seen at once.
 */
const dependencyItemsByIndex = new WeakMap<Scope["storedIndex"], readonly Item[]>();

/** The module dependencies a module stores, removed ones it still keeps included. */
function dependencyItemsOf(scope: Scope): readonly Item[] {
  const index = scope.storedIndex;
  let items = dependencyItemsByIndex.get(index);
  if (items == null) {
    items = [...index.values()].filter(({ register }) => register === MODULE_DEPENDENCIES).map(({ item }) => item);
    dependencyItemsByIndex.set(index, items);
  }
  return items;
}

/** The modules a module depends on, by id, one for each of its module dependencies that is not removed, signed or not. */
export function modulesDependedOn(scope: Scope): string[] {
  return dependencyItemsOf(scope).flatMap((item) => (item.removed ? [] : [namedModule(item.content)]));
}

/** How a published rule names a module another module's items may depend on: what Modules gives Workflow's rules in place of its generic words. */
export const MODULE_DEPENDED_ON_WORDS = "a module its own module depends on";

/** Which modules each module depends on, as its module dependencies say: what Modules gives the project for the engine to keep to. */
export const PROJECT_MODULE_DEPENDENCIES: ScopeDependencies = {
  itemOf(from, onId) {
    const naming = dependencyItemsOf(from).filter((item) => namedModule(item.content) === onId);
    const chosen = naming.find((item) => !item.removed) ?? naming[0];
    return chosen == null ? null : { id: chosen.id, removed: chosen.removed };
  },
};
