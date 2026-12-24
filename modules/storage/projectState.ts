import { getSnapshot } from "mobx-state-tree";

import type { Store } from "store";
import type {
  Basis,
  CoverageSignature,
  ImpactSignature,
  ItemContent,
  ItemSignature,
  ItemVersion,
  KeptVersion,
  Thread,
} from "workflow";

import { serializeCanonical } from "./canonicalJson";

/**
 * Version of a stored or exported project. 11 holds the product level's
 * content beside each module's content whole, each as its registers and
 * its threads, each thread in its register, with no view state and no
 * description, thread resolutions and times that may be null, each thread
 * message with its id, and threads on registers themselves; each register
 * as its register kind holds it, each item with whether it is removed and
 * the versions it rests on, and each version with its scope and whether it
 * is removed; and each one-of field of an item holding its chosen
 * alternative alone. 13 adds to each item when it was added and each
 * version it had, with when it was made and the signatures given to it.
 * 14 holds whether each module is archived apart from when it was, which
 * may be null.
 */
export const PROJECT_SCHEMA_VERSION = 14 as const;

/** One item as a module stores it. */
export interface StoredItem {
  id: string;
  kind: string;
  content: ItemContent;
  references: string[];
  dependencies: string[];
  basis: Basis;
  signature: ItemSignature | null;
  removed: boolean;
  /** When it was added; null when that is not known or not kept. */
  addedAt: string | null;
  /** Each version it had, oldest first, the last its current one; none while nothing is kept. */
  history: KeptVersion[];
}

/** One register of a module or of the product level, of any register kind: its items, removed items it keeps after they left it among them. */
export interface RegisterContent {
  items: StoredItem[];
  /** When the register last became complete; null when unknown, such as in a project imported without signature times. */
  completedAt: string | null;
}

/** One stage: a register with what it took in and the signatures on its coverages and impacts. */
export interface StageContent extends RegisterContent {
  intake: Record<string, ItemVersion>;
  coverages: Record<string, CoverageSignature>;
  impacts: Record<string, ImpactSignature>;
}

/** Everything one module, or the product level, holds: its registers, each as its register kind holds it, and its threads. */
export interface ModuleContent {
  registers: Record<string, RegisterContent | StageContent>;
  threads: Thread[];
}

export interface ModuleState {
  id: string;
  name: string;
  /** Set while it is archived, hidden from the interface, with when it was, null where that is not known, as after an import without times. */
  archived: { at: string | null } | null;
  content: ModuleContent;
}

/**
 * The project: what is stored, exported, compared and brought back. It
 * holds the product level and every module and nothing about where the
 * spec owner is looking, and not the project's name, which belongs to its
 * identity.
 */
export interface ProjectState {
  /**
   * The import in place of the project this state came from, by an id of
   * its own; absent before any. What modules keep beside the project belongs
   * to one import, so a state names whose it goes with. An export leaves it
   * out, and two states that differ in it alone read as the same.
   */
  importId?: string;
  modulesEnabled: boolean;
  /** What the product level holds, apart from every module, following the product level's workflow. */
  productLevel: ModuleContent;
  modules: ModuleState[];
}

/** A project as written out: its state with the schema it is written in. */
export interface ProjectDocument extends ProjectState {
  schemaVersion: typeof PROJECT_SCHEMA_VERSION;
}

/** A module's or the product level's content as its store holds it now. */
export function moduleContentOf(store: Store): ModuleContent {
  return getSnapshot(store) as unknown as ModuleContent;
}

export function projectDocument(state: ProjectState): ProjectDocument {
  return {
    schemaVersion: PROJECT_SCHEMA_VERSION,
    ...(state.importId == null ? {} : { importId: state.importId }),
    modulesEnabled: state.modulesEnabled,
    productLevel: state.productLevel,
    modules: state.modules,
  };
}

/** The bytes of a project as storage and exports hold it. */
export function serializeProject(state: ProjectState): string {
  return serializeCanonical(projectDocument(state));
}
