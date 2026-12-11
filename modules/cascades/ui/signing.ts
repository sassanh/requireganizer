import { attempt, notify } from "components/notices";
import type { Store } from "store";
import type { UnsignedReason } from "workflow";

import type { CascadeView } from "../view";

/** Why a unit of a set was left unsigned, as the spec owner reads it. */
const UNSIGNED_REASONS: Record<UnsignedReason, string> = { changed: "changed since the Review answer", "not-signable": "not signable yet", "not-in-set": "not signed in sets in its register" };

/**
 * Sign in one act the units a thread proposes that can be signed now, each
 * as the Review answer that proposed it saw it and each in the module or
 * the product level that holds it, telling the spec owner how many were
 * signed and why any was not. Units proposed by different Review answers,
 * or held by different modules, are signed in one set per answer and
 * module, each recording the answer it rests on.
 */
export function signProposed(holderOf: (unitId: string) => Store | null, cascade: CascadeView): void {
  attempt(async () => {
    const sets: { store: Store; proposal: string; agentId: string; units: { unitId: string; covers: string }[] }[] = [];
    const signable = cascade.proposed.filter((unit) => unit.signable);
    for (const { unitId, covers, answer } of signable) {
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
    const unsigned: string[] = [];
    for (const { store, proposal, agentId, units } of sets) {
      // The page's store hands the signature to the project's host, which answers once it is given.
      const outcome = await store.signSet({ basis: { proposal, agentId }, units });
      signed.push(...outcome.signed);
      unsigned.push(...outcome.unsigned.map(({ unitId, reason }) => `${store.unitLabel(unitId)} (${UNSIGNED_REASONS[reason]})`));
    }
    notify(`Signed ${signed.length} of ${signable.length}.${unsigned.length === 0 ? "" : ` Left unsigned: ${unsigned.join(", ")}.`}`);
  }, "The set could not be signed.");
}
