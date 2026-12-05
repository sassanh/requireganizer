import { isRecord } from "./json";

/**
 * Where the spec owner was looking in a project, as this page remembers it:
 * the module it showed, and the register and the unit with the focus each
 * module showed. It lives in the page's own storage, not in the project, so
 * looking around changes nothing stored, and another machine opens the
 * project at its first module.
 */
interface ProjectView {
  scopeId: string | null;
  registers: Record<string, string>;
  units: Record<string, string>;
}

const NO_VIEW: ProjectView = { scopeId: null, registers: {}, units: {} };

/** The entries of a record whose values are text. */
function texts(value: unknown): Record<string, string> {
  return isRecord(value) ? Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string")) : {};
}

function storageKey(projectId: string): string {
  return `requireganizer:view:${projectId}`;
}

function readView(projectId: string): ProjectView {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(storageKey(projectId)) ?? "null");
    if (!isRecord(value)) return NO_VIEW;
    return { scopeId: typeof value.scopeId === "string" ? value.scopeId : null, registers: texts(value.registers), units: texts(value.units) };
  } catch {
    // No storage, as while rendering on a server, or nothing readable in it.
    return NO_VIEW;
  }
}

function writeView(projectId: string, change: (view: ProjectView) => ProjectView): void {
  try {
    window.localStorage.setItem(storageKey(projectId), JSON.stringify(change(readView(projectId))));
  } catch {
    // Forgetting where the page was costs nothing but a click.
  }
}

/** The module this page last showed in the project. */
export function rememberedModule(projectId: string): string | null {
  return readView(projectId).scopeId;
}

export function rememberModule(projectId: string, scopeId: string): void {
  if (rememberedModule(projectId) === scopeId) return;
  writeView(projectId, (view) => ({ ...view, scopeId }));
}

/** The register this page last showed in a module of the project. */
export function rememberedRegister(projectId: string, scopeId: string): string | null {
  return readView(projectId).registers[scopeId] ?? null;
}

export function rememberRegister(projectId: string, scopeId: string, register: string): void {
  if (rememberedRegister(projectId, scopeId) === register) return;
  writeView(projectId, (view) => ({ ...view, registers: { ...view.registers, [scopeId]: register } }));
}

/** The unit that last had the focus in a module of the project, on the register it showed; null for none. */
export function rememberedUnit(projectId: string, scopeId: string): string | null {
  return readView(projectId).units[scopeId] ?? null;
}

export function rememberUnit(projectId: string, scopeId: string, unitId: string | null): void {
  if (rememberedUnit(projectId, scopeId) === unitId) return;
  writeView(projectId, (view) => {
    const { [scopeId]: _left, ...others } = view.units;
    return { ...view, units: unitId == null ? others : { ...others, [scopeId]: unitId } };
  });
}
