import { type ThreadPlace, threadKey } from "cascades";

/**
 * The open threads of a module or the product level, of `open`, the open
 * threads of the project: each thread opened in it, and each of another place
 * whose cascade's Hold has a unit in it, as a register lists a thread holding
 * its units. `holds` names the thread holding each held unit, and `hasUnit`
 * says whether a unit is in the module or the product level.
 */
export function threadsWithWorkIn<Open extends { scopeId: string; thread: { id: string } }>(
  scopeId: string,
  open: readonly Open[],
  holds: Readonly<Record<string, ThreadPlace>>,
  hasUnit: (unitId: string) => boolean,
): Open[] {
  const holding = new Set(Object.entries(holds).flatMap(([unitId, holder]) => (hasUnit(unitId) ? [threadKey(holder)] : [])));
  return open.filter((each) => each.scopeId === scopeId || holding.has(threadKey({ scopeId: each.scopeId, threadId: each.thread.id })));
}

/** An open thread with work in a module, as `threadCountPlaces` reads it: its key, its module or the product level, and its own register. */
export interface WorkingThread {
  key: string;
  scopeId: string;
  register: string;
}

/**
 * Where a module's register panel and top bar count each open thread with
 * work in the module, each module on its own: on the one register of the
 * module its work there is in, or, by null, on the module's name while its
 * work there is in two registers of the module or more. A thread's work in
 * the module is its own register, when it was opened in the module, and the
 * register of each unit of the module its cascade's Hold holds. Keys are
 * the threads' own; `holds` names each held unit's thread by its module or
 * the product level and its id, and `registerOfUnit` gives the register of
 * a unit of the module, null for a unit the module does not have.
 */
export function threadCountPlaces(
  scopeId: string,
  threads: readonly WorkingThread[],
  holds: Readonly<Record<string, { scopeId: string; threadId: string }>>,
  registerOfUnit: (unitId: string) => string | null,
): Map<string, string | null> {
  const registers = new Map<string, Set<string>>(threads.map(({ key, scopeId: each, register }) => [key, new Set(each === scopeId ? [register] : [])]));
  for (const [unitId, holder] of Object.entries(holds)) {
    const held = registers.get(`${holder.scopeId} ${holder.threadId}`);
    const register = held == null ? null : registerOfUnit(unitId);
    if (register != null) held!.add(register);
  }
  return new Map([...registers].map(([key, each]) => [key, each.size === 1 ? [...each][0]! : null]));
}
