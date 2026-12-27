import { notify, notifyFailure } from "components/notices";
import { joinedUnitText, unitText } from "lib/errors";
import type { Store } from "store";
import type { UnsignedReason } from "workflow";

import type { ProposedView } from "../view";

/** Why a unit of a set was left unsigned, as the spec owner reads it. */
const UNSIGNED_REASONS: Record<UnsignedReason, string> = { changed: "changed since the Review answer", "not-signable": "not signable yet", "not-in-set": "not signed in sets in its register" };

/**
 * Sign in one act the units given, of those a thread proposes, that can be
 * signed now, whichever modules hold them, each as the Review answer that
 * proposed it saw it and recording that answer, telling the spec owner how
 * many were signed and why any was not, or why the act was refused. `store`
 * is the module or the product level the thread is in, and `holderOf` gives
 * the one a unit left unsigned is named from. Settles once they were told.
 */
export async function signProposed(store: Store, holderOf: (unitId: string) => Store, units: readonly ProposedView[]): Promise<void> {
  try {
    // The page's store hands the signatures to the project's host, which answers once they are given.
    const { signed, unsigned } = await store.signSet(units.map(({ unitId, covers, answer }) => ({ unitId, covers, basis: { proposal: answer.messageId, agentId: answer.agentId } })));
    const left = unsigned.map(({ unitId, reason }) => unitText`${holderOf(unitId).namedUnit(unitId)} (${UNSIGNED_REASONS[reason]})`);
    notify(left.length === 0 ? `Signed ${signed.length} of ${units.length}.` : unitText`Signed ${signed.length} of ${units.length}. Left unsigned: ${joinedUnitText(left, ", ")}.`);
  } catch (error) {
    notifyFailure(error, "The set could not be signed.");
  }
}
