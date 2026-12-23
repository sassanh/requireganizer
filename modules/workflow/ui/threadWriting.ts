import { observable, runInAction } from "mobx";

/** How text is written into an open thread's message box, by the thread's id, while the box is shown and takes messages. */
const writers = observable.map<string, (text: string) => void>({}, { deep: false });

/** Let text be written into an open thread's message box while it is shown; returns how to stop. */
export function provideThreadWriter(threadId: string, write: (text: string) => void): () => void {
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
 * typed there, then open the choice of whom to send it to, as the send key
 * does; nothing is sent until the spec owner sends it. False when the box
 * is not shown or takes no message.
 */
export function writeInThread(threadId: string, text: string): boolean {
  const write = writers.get(threadId);
  write?.(text);
  return write != null;
}
