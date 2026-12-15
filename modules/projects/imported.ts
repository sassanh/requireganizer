import { exportedAgents } from "agents/record";
import { importedCascades, storedCascadesRecord } from "cascades";
import { exportedDelegation } from "delegation/record";
import { UserFacingError } from "lib/errors";
import { parseJson } from "lib/json";
import { readExport, type ReadExport, threadsOf } from "storage";

/**
 * The project an exported file holds, read by the one project parser and
 * nothing else, with what the file holds beside it: Cascades' record, the
 * agents and Delegation's record. Throws what is wrong with the file and
 * where, so that an import of it changes nothing.
 */
export function importedProject(text: string, fileName: string): ReadExport {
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
