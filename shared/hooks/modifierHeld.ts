import { useSyncExternalStore } from "react";

import { isMacPlatform } from "./shortcuts";

/** The modifiers of an event of the keyboard or the pointer. */
type Modifiers = Pick<MouseEvent, "altKey" | "ctrlKey" | "metaKey">;

/** Whether an event came with Option or Alt, Cmd or Ctrl held; on a Mac without Ctrl, as a click with it opens the context menu there. */
export function hasModifier(event: Modifiers): boolean {
  return event.altKey || event.metaKey || (event.ctrlKey && !isMacPlatform());
}

/** What says whether a modifier is held: its own keys, and the pointer, for one pressed while another window had the focus. */
const EVENTS = ["keydown", "keyup", "pointerover", "pointermove", "pointerdown"] as const;

const listeners = new Set<() => void>();
let held = false;

function note(next: boolean): void {
  if (next === held) return;
  held = next;
  for (const listener of listeners) listener();
}

const onEvent = (event: Modifiers) => note(hasModifier(event));
// A key let go in another window is not heard here.
const onBlur = () => note(false);

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0) {
    for (const name of EVENTS) window.addEventListener(name, onEvent, true);
    window.addEventListener("blur", onBlur);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    for (const name of EVENTS) window.removeEventListener(name, onEvent, true);
    window.removeEventListener("blur", onBlur);
    held = false;
  };
}

/** Follow the modifiers without rendering anything as they change, for a `useModifierHeld` that comes later to be right at once; returns a function that stops. */
export function followModifier(): () => void {
  return subscribe(() => {});
}

/** Whether a modifier `hasModifier` counts is held now, for what says beforehand what a click with it does; the click itself goes by its own event, with `hasModifier`. */
export function useModifierHeld(): boolean {
  return useSyncExternalStore(subscribe, () => held, () => false);
}
