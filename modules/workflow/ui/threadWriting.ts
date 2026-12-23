import { observable, runInAction } from "mobx";

/** How text is written into an open thread's message box, by the thread's id, while the box is shown and takes messages. */
const writers = observable.map<string, (text: string, openPicker: boolean) => void>({}, { deep: false });

/** Let text be written into an open thread's message box while it is shown, opening the choice of whom to send it to when asked; returns how to stop. */
export function provideThreadWriter(threadId: string, write: (text: string, openPicker: boolean) => void): () => void {
  runInAction(() => writers.set(threadId, write));
  return () => {
    if (writers.get(threadId) === write) runInAction(() => writers.delete(threadId));
  };
}

/** Whether an open thread's message box is shown and takes messages now, so text can be written into it. */
export function canWriteInThread(threadId: string): boolean {
  return writers.has(threadId);
}

/**
 * Write text into an open thread's message box, below anything already
 * typed there, then, unless `openPicker` is false, such as for text the
 * spec owner is still to fill in, open the choice of whom to send it to, as
 * the send key does; nothing is sent until the spec owner sends it. False
 * when the box is not shown or takes no message.
 */
export function writeInThread(threadId: string, text: string, openPicker = true): boolean {
  const write = writers.get(threadId);
  write?.(text, openPicker);
  return write != null;
}
