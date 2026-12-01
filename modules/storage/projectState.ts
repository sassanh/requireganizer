import { getSnapshot } from "mobx-state-tree";

import { PRODUCT_LEVEL_ID } from "modules";
import type { Store } from "store";
import type {
  CoverageSignature,
  ImpactSignature,
  ItemContent,
  ItemSignature,
  ItemVersion,
  Removal,
  Thread,
} from "workflow";

import { serializeCanonical } from "./canonicalJson";

/**
 * Version of a stored or exported project. 9 holds the product level's
 * content beside each module's content whole, each as its registers and
 * its threads, each thread in its register, with no view state and no
 * description, thread resolutions and times that may be null, each thread
 * message with its id, and threads on registers themselves.
 */
export const PROJECT_SCHEMA_VERSION = 9 as const;

/** One item as a module stores it. */
export interface StoredItem {
  id: string;
  kind: string;
  content: ItemContent;
  references: string[];
  dependencies: string[];
  basis: Record<string, string>;
  signature: ItemSignature | null;
  removal: Removal | null;
}

/** One register of a module or of the product level: its items and, for a stage, what it took in and the signatures on its coverages and impacts. */
export interface RegisterContent {
  items: StoredItem[];
  intake: Record<string, ItemVersion>;
  coverages: Record<string, CoverageSignature>;
  impacts: Record<string, ImpactSignature>;
  /** When the register last became complete; null when unknown, such as in a project imported without signature times. */
  completedAt: string | null;
}

/** Everything one module, or the product level, holds: its registers and its threads. */
export interface ModuleContent {
  registers: Record<string, RegisterContent>;
  threads: Thread[];
}

export interface ModuleState {
  id: string;
  name: string;
  /** Set when archived: kept for round trips, hidden from the interface. */
  archivedAt: string | null;
  content: ModuleContent;
}

/**
 * The project: what is stored, exported, compared and brought back. It
 * holds the product level and every module and nothing about where the
 * spec owner is looking, and not the project's name, which belongs to its
 * identity.
 */
export interface ProjectState {
  modulesEnabled: boolean;
  /** What the product level holds, apart from every module, following the product level's workflow. */
  productLevel: ModuleContent;
  modules: ModuleState[];
}

/** A project as written out: its state with the schema it is written in. */
export interface ProjectDocument extends ProjectState {
  schemaVersion: typeof PROJECT_SCHEMA_VERSION;
}

/**
 * The product level and the modules a session holds while a project is
 * open, which of them it shows, and the order the spec owner arranged the
 * modules in. What is shown keeps here the content it had when it was last
 * shown; its store holds the current one. The arrangement is no part of
 * the project's state, so history never records or brings it back.
 */
export interface ModuleRegistry extends ProjectState {
  /** The id of what is shown: a visible module's, or `PRODUCT_LEVEL_ID` for the product level. */
  shownId: string;
  /** Module ids in the order the spec owner arranged them; a module it does not name follows those it names. */
  arrangement: readonly string[];
}

/** A module's or the product level's content as its store holds it now. */
export function moduleContentOf(store: Store): ModuleContent {
  return getSnapshot(store) as unknown as ModuleContent;
}

/** The one derivation of the project's state, from the session's registry and the shown store, whose content goes back to what it shows. */
export function projectState(registry: ModuleRegistry, shown: Store): ProjectState {
  if (registry.shownId === PRODUCT_LEVEL_ID) {
    return { modulesEnabled: registry.modulesEnabled, productLevel: moduleContentOf(shown), modules: registry.modules };
  }
  return {
    modulesEnabled: registry.modulesEnabled,
    productLevel: registry.productLevel,
    modules: registry.modules.map((module) =>
      module.id === registry.shownId ? { ...module, content: moduleContentOf(shown) } : module,
    ),
  };
}

export function projectDocument(state: ProjectState): ProjectDocument {
  return { schemaVersion: PROJECT_SCHEMA_VERSION, modulesEnabled: state.modulesEnabled, productLevel: state.productLevel, modules: state.modules };
}

/** The bytes of a project as storage and exports hold it. */
export function serializeProject(state: ProjectState): string {
  return serializeCanonical(projectDocument(state));
}
