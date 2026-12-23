import { observable, runInAction } from "mobx";

import { type ThreadPlace, threadKey } from "cascades";

/** A register of a module or of the product level, by the module's or the product level's id. */
export interface ReviewedRegister {
  scopeId: string;
  register: string;
}

/** How each open thread's own Review panel opens with a register chosen, by thread key, while its Review button is shown. */
const openers = observable.map<string, (at: ReviewedRegister) => void>({}, { deep: false });

/** Let a thread's Review panel be opened from elsewhere while its Review button is shown; returns how to stop. */
export function provideThreadReview(place: ThreadPlace, open: (at: ReviewedRegister) => void): () => void {
  const key = threadKey(place);
  runInAction(() => openers.set(key, open));
  return () => {
    if (openers.get(key) === open) runInAction(() => openers.delete(key));
  };
}

/** Whether a thread's Review button is shown now, so its Review panel can be opened. */
export function canReviewThread(place: ThreadPlace): boolean {
  return openers.has(threadKey(place));
}

/** Open a thread's own Review panel, as its Review button does, with the register `at` chosen; false while the button is not shown. */
export function openThreadReview(place: ThreadPlace, at: ReviewedRegister): boolean {
  const open = openers.get(threadKey(place));
  open?.(at);
  return open != null;
}
