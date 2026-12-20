import { destroy } from "mobx-state-tree";

import { exportedAgents } from "agents/record";
import { importedCascades, storedCascadesRecord } from "cascades";
import { exportedDelegation } from "delegation/record";
import { UserFacingError } from "lib/errors";
import { parseJson } from "lib/json";
import { createProjectStore, PRODUCT_LEVEL_ID } from "modules";
import { type ProjectState, readExport, type ReadExport, threadsOf } from "storage";

/**
 * The project an exported file holds, read by the one project parser and
 * nothing else, with what the file holds beside it: Cascades' record, the
 * agents and Delegation's record. Throws what is wrong with the file and
 * where, so that an import of it changes nothing; a file whose items close
 * a dependency cycle is refused too.
 */
export function importedProject(text: string, fileName: string): ReadExport {
  const read = readFile(text, fileName);
  refuseDependencyCycles(read.state, fileName);
  return read;
}

function readFile(text: string, fileName: string): ReadExport {
  try {
    const read = readExport(parseJson(text, "The file"));
    // Only what goes with the threads the file holds comes with it, each as its module reads it.
    const threads = threadsOf(read.state);
    const cascades = read.beside.cascades == null ? {} : importedCascades(read.beside.cascades, threads);
    return {
      state: read.state,
      beside: {
        cascades: Object.keys(cascades).length === 0 ? null : storedCascadesRecord(cascades),
        agents: exportedAgents(read.beside.agents),
        delegation: exportedDelegation(read.beside.delegation, threads),
      },
    };
  } catch (error) {
    const problem = error instanceof Error ? error.message : String(error);
    throw new UserFacingError(
      `${fileName} was not imported, and nothing changed. ${problem} Import a file this version of Requireganizer exported.`,
      error,
    );
  }
}

/**
 * Refuse a project whose items close a dependency cycle, naming each cycle
 * by its items' codes in order, with the module or the product level that
 * holds them: an item's state rests on what it depends on, so a project
 * holding such a cycle could not be shown. Read on a store of its own,
 * before the project is shown or stored.
 */
function refuseDependencyCycles(state: ProjectState, fileName: string): void {
  const store = createProjectStore(state, []);
  try {
    const cycles = store.allScopes.flatMap((scope) => {
      const found = scope.dependencyCycleProblems([...scope.storedIndex.keys()]);
      if (found.length === 0) return [];
      const id = store.idOf(scope);
      const where = !store.modulesEnabled ? null : id === PRODUCT_LEVEL_ID ? "The product level" : (store.modules.find((module) => module.id === id)?.name ?? null);
      return found.map((problem) => (where == null ? String(problem) : `${where}: ${String(problem)}`));
    });
    if (cycles.length > 0) throw new UserFacingError(`${fileName} was not imported, and nothing changed. Its items depend on each other in a cycle:\n${cycles.join("\n")}`);
  } finally {
    destroy(store);
  }
}
