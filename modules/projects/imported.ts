import { destroy } from "mobx-state-tree";

import { exportedAgents } from "agents/record";
import { importedCascades, parkedAnnotation, parkedChangesOf, storedCascadesRecord } from "cascades";
import { exportedDelegation } from "delegation/record";
import { UserFacingError } from "lib/errors";
import { InvalidJsonError, isRecord, parseJson } from "lib/json";
import { createProjectStore, PRODUCT_LEVEL_ID } from "modules";
import { type ExportedBeside, type ProjectState, readExport, type ReadExport, threadsOf } from "storage";
import type { Store } from "store";
import { unknownFields } from "workflow";

/**
 * The project an exported file holds, read by the one project parser and
 * nothing else, with what the file holds beside it: Cascades' record, the
 * agents and Delegation's record. Throws what is wrong with the file and
 * where, so that an import of it changes nothing: a file no export could
 * have written, in its own shape or in what its items hold.
 */
export function importedProject(text: string, fileName: string): ReadExport {
  const read = readFile(text, fileName);
  refuseFaultyItems(read.state, fileName);
  return read;
}

/** The JSON a file holds; null for one that begins as no export does, cut short or not, since an export is one JSON object. Throws where any other that is no JSON breaks. */
function fileJson(text: string): unknown {
  if (!text.trimStart().startsWith("{")) return null;
  try {
    return parseJson(text, "It");
  } catch (error) {
    throw new InvalidJsonError(`The file is not an export, or is one cut short or damaged. ${(error as Error).message}`, error);
  }
}

function readFile(text: string, fileName: string): ReadExport {
  try {
    const read = readExport(fileJson(text));
    refuseFaultyParkedChanges(read.state);
    const threads = threadsOf(read.state);
    const cascades = readWhole(read.beside, "cascades", (kept) => importedCascades(kept, threads));
    return {
      state: read.state,
      beside: {
        cascades: cascades == null ? null : storedCascadesRecord(cascades),
        agents: readWhole(read.beside, "agents", exportedAgents),
        delegation: readWhole(read.beside, "delegation", (kept) => exportedDelegation(kept, threads)),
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
 * What `read` reads of what the file holds beside the project under `key`;
 * null when it holds nothing there. Every module reads its own record
 * leaving out what it cannot read, as the app does with what it stored; an
 * export holds nothing its module leaves out, so a file that does is refused,
 * whatever the module reads.
 */
function readWhole<Taken>(beside: ExportedBeside, key: keyof ExportedBeside, read: (kept: unknown) => Taken): Taken | null {
  const kept = beside[key];
  if (kept == null) return null;
  const taken = read(kept);
  refuseLeftOut(`The project's ${key}`, kept, taken ?? {});
  return taken;
}

/** Refuse a file whose threads hold parked changes Cascades leaves out. */
function refuseFaultyParkedChanges(state: ProjectState): void {
  for (const { threads } of [state.productLevel, ...state.modules.map(({ content }) => content)]) {
    for (const thread of threads) {
      const { key, value } = parkedAnnotation(parkedChangesOf(thread));
      const kept = thread.annotations?.[key];
      if (kept !== undefined) refuseLeftOut(`Thread ${thread.id}'s ${key}`, kept, value);
    }
  }
}

/** Refuse a file for what a module left out when it read `held`, named by `label`, as `taken`. */
function refuseLeftOut(label: string, held: unknown, taken: unknown): void {
  const leftOut = placeLeftOut(held, taken);
  if (leftOut != null) throw new InvalidJsonError(`${label}${leftOut} is not something Requireganizer exports.`);
}

/** Where `taken` first differs from what `held` says, as the place in `held`, such as ".waits[1].since"; null where it holds all of it. A key it adds is no difference, nor is an empty list or object it leaves out. */
function placeLeftOut(held: unknown, taken: unknown): string | null {
  if (Array.isArray(held) && Array.isArray(taken)) {
    for (const [index, entry] of held.entries()) {
      const place = placeLeftOut(entry, taken[index]);
      // With an entry left out, every one after it stands where another did, so the entry alone is named.
      if (place != null) return held.length === taken.length ? `[${index}]${place}` : `[${index}]`;
    }
    return null;
  }
  if (isRecord(held) && isRecord(taken)) {
    for (const [key, entry] of Object.entries(held)) {
      const place = Object.hasOwn(taken, key) ? placeLeftOut(entry, taken[key]) : isEmpty(entry) ? null : "";
      if (place != null) return `${/^\w+$/.test(key) ? `.${key}` : `[${JSON.stringify(key)}]`}${place}`;
    }
    return null;
  }
  return Object.is(held, taken) ? null : "";
}

const isEmpty = (value: unknown): boolean => typeof value === "object" && value !== null && Object.keys(value).length === 0;

/**
 * Refuse a project no export could hold for what its items hold, naming each
 * such item by its code, with the module or the product level that holds it:
 * an item with a field its kind does not have; and items closing a dependency
 * cycle, as an item's state rests on what it depends on, so a project holding
 * a cycle could not be shown. Read on a store of its own, before the project
 * is shown or stored.
 */
function refuseFaultyItems(state: ProjectState, fileName: string): void {
  const store = createProjectStore(state, []);
  const refuse = (what: string, problemsOf: (scope: Store) => readonly unknown[]) => {
    const problems = store.allScopes.flatMap((scope) => {
      const id = store.idOf(scope);
      const where = !store.modulesEnabled ? null : id === PRODUCT_LEVEL_ID ? "The product level" : (store.modules.find((module) => module.id === id)?.name ?? null);
      return problemsOf(scope).map((problem) => (where == null ? String(problem) : `${where}: ${String(problem)}`));
    });
    if (problems.length > 0) throw new UserFacingError(`${fileName} was not imported, and nothing changed. ${what}:\n${problems.join("\n")}`);
  };
  try {
    refuse("Its items hold fields their kinds do not have", (scope) =>
      [...scope.storedIndex.values()].flatMap(({ item }) => unknownFields(scope.workflow.kind(item.kind).fields, item.content).map((name) => `${scope.linkName(item.id)} holds ${JSON.stringify(name)}.`)),
    );
    refuse("Its items depend on each other in a cycle", (scope) => scope.dependencyCycleProblems([...scope.storedIndex.keys()]));
  } finally {
    destroy(store);
  }
}
