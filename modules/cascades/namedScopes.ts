import type { Store } from "store";

import type { RegisterAt } from "./record";

/** The modules of a project and its product level, as `namedScopes` lists them, and what each holds, by its id. */
export interface NamedScopes {
  scopes: readonly { id: string; name: string | null }[];
  scopeStore: (scopeId: string) => Store | null;
}

/** The module or the product level holding a unit, and its register; null for a unit none holds. */
export function unitPlace({ scopes, scopeStore }: NamedScopes, unitId: string): { scopeId: string; store: Store; register: string } | null {
  for (const { id } of scopes) {
    const store = scopeStore(id);
    const register = store?.unitState(unitId)?.register;
    if (store != null && register != null) return { scopeId: id, store, register };
  }
  return null;
}

/** A register at the front, as the page names it: its module's name, where the project has modules, and its label. */
export function frontLabel({ scopes, scopeStore }: NamedScopes, line: RegisterAt): string {
  const name = scopes.find(({ id }) => id === line.scopeId)?.name ?? null;
  return [name, scopeStore(line.scopeId)?.registerLabel(line.register) ?? line.register].filter((part) => part != null).join(" · ");
}
