import { observable, runInAction } from "mobx";

import { type ThreadPlace, threadKey } from "cascades";

/** A register of a module or of the product level, by the module's or the product level's id. */
export interface ReviewedRegister {
  scopeId: string;
  register: string;
}

/** A thread's own Review panel: how it opens with a register chosen, and how many units the request it then opens with asks to review. */
export interface ThreadReviewOpener {
  open: (at: ReviewedRegister) => void;
  count: (at: ReviewedRegister) => number;
}

/** Each open thread's own Review panel, by thread key, while its Review button is shown. */
const openers = observable.map<string, ThreadReviewOpener>({}, { deep: false });

/** Let a thread's Review panel be opened from elsewhere while its Review button is shown; returns how to stop. */
export function provideThreadReview(place: ThreadPlace, opener: ThreadReviewOpener): () => void {
  const key = threadKey(place);
  runInAction(() => openers.set(key, opener));
  return () => {
    if (openers.get(key) === opener) runInAction(() => openers.delete(key));
  };
}

/** Whether a thread's Review button is shown now, so its Review panel can be opened. */
export function canReviewThread(place: ThreadPlace): boolean {
  return openers.has(threadKey(place));
}

/** Open a thread's own Review panel, as its Review button does, with the register `at` chosen; false while the button is not shown. */
export function openThreadReview(place: ThreadPlace, at: ReviewedRegister): boolean {
  const opener = openers.get(threadKey(place));
  opener?.open(at);
  return opener != null;
}

/** How many units the request a thread's own Review panel opens with for the register `at` asks to review; 0 while its Review button is not shown. */
export function threadReviewCount(place: ThreadPlace, at: ReviewedRegister): number {
  return openers.get(threadKey(place))?.count(at) ?? 0;
}
