/** A unit's address: an item by its id, a coverage or an impact by the stage that asks for it and the item it is on. */
export type UnitAddress =
  | { kind: "item"; itemId: string }
  | { kind: "coverage"; stage: string; itemId: string }
  | { kind: "impact"; stage: string; itemId: string };

export function coverageUnitId(stage: string, itemId: string): string {
  return `coverage:${stage}:${itemId}`;
}

export function impactUnitId(stage: string, itemId: string): string {
  return `impact:${stage}:${itemId}`;
}

/**
 * Where a thread shows in its register: on its unit, or, for a thread on
 * the register itself, in a place of its own among the register's threads,
 * which names no unit.
 */
export function threadPlace(thread: { id: string; unitId: string | null }): string {
  return thread.unitId ?? `register-thread:${thread.id}`;
}

export function parseUnitId(unitId: string): UnitAddress {
  const [kind, stage, itemId, ...rest] = unitId.split(":");
  if ((kind === "coverage" || kind === "impact") && stage != null && itemId != null && rest.length === 0) {
    return { kind, stage, itemId };
  }
  return { kind: "item", itemId: unitId };
}

/**
 * Where signing a unit moves the focus: from `from`, among the units its
 * register showed before the signature, in `shownBefore`, to the next one,
 * wrapping around, that is not approved, or with `toSignable` that is
 * signable. The page sends it with the signature, so the step records the
 * move with the change.
 */
export interface SignatureFocusMove {
  from: string;
  shownBefore: string[];
  toSignable: boolean;
}

/**
 * The unit now in the place of one that is gone: of the units its register
 * showed around it, in `shownBefore`, the next that still exists, else the
 * nearest before it that does; null for the register itself, when none does or
 * the unit was not shown there.
 */
export function unitInPlaceOf(unitId: string, shownBefore: readonly string[], exists: (unitId: string) => boolean): string | null {
  const index = shownBefore.indexOf(unitId);
  if (index === -1) return null;
  return (
    shownBefore.slice(index + 1).find(exists) ??
    shownBefore.slice(0, index).reverse().find(exists) ??
    null
  );
}

/**
 * The items a unit rests on: an item's references and dependencies, and none
 * for a removed item, since signing its removal only takes it out; a
 * coverage's item and the items referencing it; an impact's item.
 */
export function unitRestsOn<Item>(
  scope: {
    unitState(unitId: string): { kind: "item"; itemId: string; removed: boolean } | { kind: "coverage"; itemId: string; referencing: readonly string[] } | { kind: "impact"; itemId: string } | null;
    locate(id: string): { item: Item } | null;
    heldLinks(item: Item): ReadonlySet<string>;
  },
  unitId: string,
): string[] {
  const state = scope.unitState(unitId);
  switch (state?.kind) {
    case "item": {
      if (state.removed) return [];
      const located = scope.locate(state.itemId);
      return located == null ? [] : [...scope.heldLinks(located.item)];
    }
    case "coverage":
      return [state.itemId, ...state.referencing];
    case "impact":
      return [state.itemId];
    default:
      return [];
  }
}

/**
 * Those of `units` that one act can sign in a set, in groups the act signs
 * one after another, each after the groups whose units it rests on: a unit
 * that `signableInSet` says can be signed once the other units taken are
 * signed is taken, whatever the way they rest on each other, so that a
 * chain is taken whole and units resting on each other in a cycle are taken
 * together, in one group. `restsOn` gives the unit ids a unit rests on, of
 * which only those among `units` count. Groups that rest on none still
 * waiting come in the order of `units`, as does each group's units.
 */
export function oneActGroups<Unit extends { unitId: string }>(units: readonly Unit[], signableInSet: (unit: Unit, signedFirst: ReadonlySet<string>) => boolean, restsOn: (unit: Unit) => readonly string[]): Unit[][] {
  // The most units each signable once all the others are: a unit leaves while it is not, until none does.
  let taken = [...new Map(units.map((unit) => [unit.unitId, unit])).values()];
  for (;;) {
    const ids = new Set(taken.map(({ unitId }) => unitId));
    const kept = taken.filter((unit) => signableInSet(unit, ids));
    if (kept.length === taken.length) break;
    taken = kept;
  }
  const index = new Map(taken.map((unit, at) => [unit.unitId, at]));
  const next = taken.map((unit) => [...new Set(restsOn(unit))].flatMap((id) => (index.has(id) && id !== unit.unitId ? [index.get(id)!] : [])));
  // Units resting on each other in a cycle make one group, each group after those it rests on.
  const groupOf = stronglyConnected(next);
  const groups = new Map<number, number[]>();
  taken.forEach((_, at) => groups.set(groupOf[at]!, [...(groups.get(groupOf[at]!) ?? []), at]));
  const restsOnGroups = new Map([...groups.keys()].map((group) => [group, new Set(groups.get(group)!.flatMap((at) => next[at]!.map((to) => groupOf[to]!)).filter((to) => to !== group))]));
  const ordered: Unit[][] = [];
  const signedFirst = new Set<string>();
  const done = new Set<number>();
  let waiting = [...groups.keys()].sort((left, right) => groups.get(left)![0]! - groups.get(right)![0]!);
  while (waiting.length > 0) {
    // A group resting on another waits for it: every cycle is in one group, so some group is always ready.
    const ready = waiting.filter((group) => [...restsOnGroups.get(group)!].every((to) => done.has(to)));
    for (const group of ready) {
      const members = groups.get(group)!.map((at) => taken[at]!);
      const together = new Set([...signedFirst, ...members.map(({ unitId }) => unitId)]);
      done.add(group);
      if (!members.every((unit) => signableInSet(unit, together))) continue;
      for (const { unitId } of members) signedFirst.add(unitId);
      ordered.push(members);
    }
    waiting = waiting.filter((group) => !done.has(group));
  }
  return ordered;
}

/** Those of `units` that one act can sign in a set, as `oneActGroups` takes them, in the order it signs them. */
export function signableInOneAct<Unit extends { unitId: string }>(units: readonly Unit[], signableInSet: (unit: Unit, signedFirst: ReadonlySet<string>) => boolean, restsOn: (unit: Unit) => readonly string[]): Unit[] {
  return oneActGroups(units, signableInSet, restsOn).flat();
}

/** The strongly connected parts of a graph given by each node's next nodes, as one number per node, the same for the nodes of one part. */
function stronglyConnected(next: readonly (readonly number[])[]): number[] {
  const part = next.map(() => -1);
  const order = next.map(() => -1);
  const low = next.map(() => 0);
  const stack: number[] = [];
  const onStack = new Set<number>();
  let counter = 0;
  let parts = 0;
  for (let root = 0; root < next.length; root += 1) {
    if (order[root] !== -1) continue;
    // Walked without recursion, so that a long chain does not run out of stack.
    const walk: { node: number; edge: number }[] = [{ node: root, edge: 0 }];
    order[root] = low[root] = counter++;
    stack.push(root);
    onStack.add(root);
    while (walk.length > 0) {
      const top = walk.at(-1)!;
      const edges = next[top.node]!;
      if (top.edge < edges.length) {
        const to = edges[top.edge++]!;
        if (order[to] === -1) {
          order[to] = low[to] = counter++;
          stack.push(to);
          onStack.add(to);
          walk.push({ node: to, edge: 0 });
        } else if (onStack.has(to)) low[top.node] = Math.min(low[top.node]!, order[to]!);
        continue;
      }
      walk.pop();
      const parent = walk.at(-1);
      if (parent != null) low[parent.node] = Math.min(low[parent.node]!, low[top.node]!);
      if (low[top.node] === order[top.node]) {
        for (;;) {
          const node = stack.pop()!;
          onStack.delete(node);
          part[node] = parts;
          if (node === top.node) break;
        }
        parts += 1;
      }
    }
  }
  return part;
}

/** Why a unit is not approved, each reason the spec owner is shown. */
export enum NotApprovedReason {
  NoSignature = "no-signature",
  OpenThread = "open-thread",
  OutOfDate = "out-of-date",
}

export const NOT_APPROVED_REASON_LABELS: Record<NotApprovedReason, string> = {
  [NotApprovedReason.NoSignature]: "No counting signature",
  [NotApprovedReason.OpenThread]: "Open thread",
  [NotApprovedReason.OutOfDate]: "Out of date",
};

/** Why an item an out-of-date item references or depends on makes it out of date. */
export enum LinkReason {
  Changed = "changed",
  Removed = "removed",
  NotApproved = "not-approved",
  OutOfDate = "out-of-date",
}

/** How an item that no longer exists is named, wherever it was named. */
export const REMOVED_ITEM = "a removed item";

export const LINK_REASON_LABELS: Record<LinkReason, string> = {
  [LinkReason.Changed]: "changed",
  [LinkReason.Removed]: "removed",
  [LinkReason.NotApproved]: "not approved",
  [LinkReason.OutOfDate]: "out of date itself",
};

/** What a signable item would be signed as, each item counted once. */
export enum SignableCategory {
  New = "new",
  Changed = "changed",
  OutOfDate = "out-of-date",
}

export const SIGNABLE_CATEGORY_LABELS: Record<SignableCategory, string> = {
  [SignableCategory.New]: "new",
  [SignableCategory.Changed]: "changed",
  [SignableCategory.OutOfDate]: "out of date",
};

/** A register's progress: whether it holds items, and whether everything in it is approved. */
export type RegisterProgress = "empty" | "in-progress" | "complete";

export const REGISTER_PROGRESS_LABELS: Record<RegisterProgress, string> = {
  empty: "Empty",
  "in-progress": "In progress",
  complete: "Complete",
};

/**
 * The cycles `follow` closes among the items reachable from `starts`, each
 * as its items in order, every item resting on the next and the last on the
 * first, from the item the walk met first; an item resting on itself is a
 * cycle of one. Each item is walked once, so a cycle is found once, and two
 * cycles sharing items may both be found.
 */
export function dependencyCycles(starts: readonly string[], follow: (id: string) => readonly string[]): string[][] {
  const walking: string[] = [];
  const walked = new Set<string>();
  const cycles: string[][] = [];
  const walk = (id: string): void => {
    walked.add(id);
    walking.push(id);
    for (const next of new Set(follow(id))) {
      const at = walking.indexOf(next);
      if (at >= 0) cycles.push(walking.slice(at));
      else if (!walked.has(next)) walk(next);
    }
    walking.pop();
  };
  for (const id of starts) if (!walked.has(id)) walk(id);
  return cycles;
}
