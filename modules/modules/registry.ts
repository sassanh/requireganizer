import { InvalidJsonError } from "lib/json";


/**
 * The one module every project holds before modules are enabled: its id
 * and its pre-enable name. Never shown to the user; enabling modules
 * renames it to the first real module name.
 */
export const LEGACY_MODULE_ID = "main";

/** What these rules read of a module, whether a stored one or one of a live project. */
interface ModuleEntry {
  id: string;
  name: string;
  /** Set when archived: kept for round trips, hidden from the interface. */
  archivedAt: string | null;
}

/** The stored spelling of a name: whitespace collapsed to single spaces. */
function collapseWhitespace(name: string): string {
  return name.trim().replace(/\s+/g, " ");
}

/**
 * The one form a name is compared in, so every uniqueness check agrees
 * on what "the same name" means.
 */
function moduleNameKey(name: string): string {
  return collapseWhitespace(name).toLowerCase();
}

export function normalizeModuleName(value: unknown): string {
  const name = typeof value === "string" ? collapseWhitespace(value) : "";
  if (name.length === 0) {
    throw new InvalidJsonError("Module name cannot be empty.");
  }
  if (name.length > 60) {
    throw new InvalidJsonError("Module name must be 60 characters or fewer.");
  }
  if (/[\\/]/.test(name)) {
    throw new InvalidJsonError("Module name cannot contain slashes.");
  }
  // A module name becomes a directory in code exports; "." and ".." would
  // walk the archive target's parent.
  if (name === "." || name === "..") {
    throw new InvalidJsonError('Module name cannot be "." or "..".');
  }
  return name;
}

/** Names are unique across every module, archived ones included. */
export function assertModuleNameAvailable(
  name: string,
  modules: readonly ModuleEntry[],
): void {
  const wanted = moduleNameKey(name);
  if (modules.some((module) => moduleNameKey(module.name) === wanted)) {
    throw new InvalidJsonError(`A module named “${name}” already exists.`);
  }
}

/**
 * The modules that are not archived, in the order the project's state holds
 * them, which means nothing to a person: whatever lists modules to the spec
 * owner or an agent takes `listedModules`.
 */
export function visibleModules<State extends { modules: readonly ModuleEntry[] }>(
  state: State,
): State["modules"][number][] {
  return state.modules.filter((module) => module.archivedAt == null);
}

/** What the project's record keeps of the arrangement; what cannot be read is left out. */
export function parseModuleArrangement(value: unknown): readonly string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

/**
 * The modules that are not archived in the order the spec owner arranged
 * them, those the arrangement does not name after those it names: the one
 * order every list of modules shows.
 */
export function listedModules<State extends { modules: readonly ModuleEntry[]; arrangement: readonly string[] }>(
  state: State,
): State["modules"][number][] {
  const place = new Map(state.arrangement.map((id, index) => [id, index]));
  const unnamed = state.arrangement.length;
  return visibleModules(state)
    .map((module, index) => ({ module, index, place: place.get(module.id) ?? unnamed }))
    .sort((first, second) => first.place - second.place || first.index - second.index)
    .map(({ module }) => module);
}

/** The visible module a name names, compared as names are compared for uniqueness. */
export function visibleModuleNamed<State extends { modules: readonly ModuleEntry[] }>(
  state: State,
  name: string,
): State["modules"][number] | null {
  const wanted = moduleNameKey(name);
  return visibleModules(state).find(
    (module) => moduleNameKey(module.name) === wanted,
  ) ?? null;
}

/** The visible module an id names; null for an unknown or archived one. */
export function visibleModuleWithId<State extends { modules: readonly ModuleEntry[] }>(state: State, id: string): State["modules"][number] | null {
  return visibleModules(state).find((module) => module.id === id) ?? null;
}

/** One module as the interface lists it. */
export interface ModuleSummary {
  id: string;
  name: string;
  active: boolean;
}

/** The listed modules of a project as the interface lists them, `shownId` naming the one shown. */
export function moduleSummaries(project: { modules: readonly ModuleEntry[]; arrangement: readonly string[] }, shownId: string): ModuleSummary[] {
  return listedModules(project).map((module) => ({ id: module.id, name: module.name, active: module.id === shownId }));
}

/** The archived modules of a project, most recently archived first. */
export function archivedModuleSummaries(project: { modules: readonly ModuleEntry[] }): ModuleSummary[] {
  return project.modules
    .filter((module) => module.archivedAt != null)
    .sort((first, second) => second.archivedAt!.localeCompare(first.archivedAt!))
    .map((module) => ({ id: module.id, name: module.name, active: false }));
}
