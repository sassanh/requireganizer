import { attempt, notify } from "components/notices";
import { joinedUnitText, unitText } from "lib/errors";
import type { Store } from "store";
import type { UnsignedReason } from "workflow";

import type { ProposedView } from "../view";

/** Why a unit of a set was left unsigned, as the spec owner reads it. */
const UNSIGNED_REASONS: Record<UnsignedReason, string> = { changed: "changed since the Review answer", "not-signable": "not signable yet", "not-in-set": "not signed in sets in its register" };

/**
 * Sign in one act the units given, of those a thread proposes, that can be
 * signed now, each as the Review answer that proposed it saw it and each in
 * the module or the product level that holds it, telling the spec owner how
 * many were signed and why any was not. Units proposed by different Review
 * answers, or held by different modules, are signed in one set per answer
 * and module, each recording the answer it rests on.
 */
export function signProposed(holderOf: (unitId: string) => Store | null, units: readonly ProposedView[]): void {
  attempt(async () => {
    const sets: { store: Store; proposal: string; agentId: string; units: { unitId: string; covers: string }[] }[] = [];
    for (const { unitId, covers, answer } of units) {
      const store = holderOf(unitId);
      if (store == null) continue;
      let entry = sets.find((set) => set.store === store && set.proposal === answer.messageId);
      if (entry == null) {
        entry = { store, proposal: answer.messageId, agentId: answer.agentId, units: [] };
        sets.push(entry);
      }
      entry.units.push({ unitId, covers });
    }
    const signed: string[] = [];
    let unsigned: { store: Store; unitId: string; reason: UnsignedReason }[] = [];
    let waiting = sets;
    while (waiting.length > 0) {
      const signedBefore = signed.length;
      const again: typeof sets = [];
      unsigned = unsigned.filter(({ reason }) => reason !== "not-signable");
      for (const set of waiting) {
        const { store, proposal, agentId, units: waitingUnits } = set;
        // The page's store hands the signature to the project's host, which answers once it is given.
        const outcome = await store.signSet({ basis: { proposal, agentId }, units: waitingUnits });
        signed.push(...outcome.signed);
        unsigned.push(...outcome.unsigned.map(({ unitId, reason }) => ({ store, unitId, reason })));
        const left = new Set(outcome.unsigned.flatMap(({ unitId, reason }) => (reason === "not-signable" ? [unitId] : [])));
        if (left.size > 0) again.push({ ...set, units: waitingUnits.filter(({ unitId }) => left.has(unitId)) });
      }
      // A unit resting on one another set signed later in the act is tried again, while the act still signs something.
      waiting = signed.length > signedBefore ? again : [];
    }
    const left = unsigned.map(({ store, unitId, reason }) => unitText`${store.namedUnit(unitId)} (${UNSIGNED_REASONS[reason]})`);
    notify(left.length === 0 ? `Signed ${signed.length} of ${units.length}.` : unitText`Signed ${signed.length} of ${units.length}. Left unsigned: ${joinedUnitText(left, ", ")}.`);
  }, "The set could not be signed.");
}
