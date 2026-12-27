import { type RefCallback, useCallback, useEffect } from "react";

/** How often an overlay looks whether the focus is lost, in milliseconds: not every browser has an event for it. */
const LOOK_EVERY_MS = 50;

/** What last had the focus in the overlays that keep it, and which of them it was in. */
let last: { overlay: HTMLElement; element: Element } | null = null;

/** Whether an element can no longer have the focus: it left the page, or it is disabled. */
function isGone(element: Element): boolean {
  return !element.isConnected || element.matches(":disabled");
}

/** Whether the focus is in an overlay that keeps it, or was until what had it there went away, so the overlay is about to take it. */
export function isFocusKept(): boolean {
  if (last?.overlay.isConnected !== true) return false;
  return last.overlay.contains(document.activeElement) || (document.activeElement === document.body && isGone(last.element));
}

/** Keep the focus in `overlay`, opened from `opener`; returns how to stop. */
function keepFocus(overlay: HTMLElement, opener: HTMLElement | null): () => void {
  const onFocusIn = (event: FocusEvent) => {
    if (event.target instanceof Element) last = { overlay, element: event.target };
  };
  const look = () => {
    if (document.activeElement === document.body && ((last?.overlay === overlay && isGone(last.element)) || opener?.isConnected === false)) overlay.focus({ preventScroll: true });
  };
  overlay.addEventListener("focusin", onFocusIn);
  const looking = window.setInterval(look, LOOK_EVERY_MS);
  return () => {
    overlay.removeEventListener("focusin", onFocusIn);
    window.clearInterval(looking);
    if (last?.overlay === overlay) last = null;
  };
}

/**
 * Keeps the focus in an overlay, where Escape closes it: when what had the
 * focus goes away, such as a button whose action is done, the overlay takes
 * it. The overlay is the element given the returned ref, and must be able to
 * take the focus. The focus stays where it is when something else has it.
 *
 * For an overlay that does not give the focus back itself, `opener` is what
 * opened it: once the overlay closes, however it closes, the focus goes to
 * the opener or, where that is gone, to the nearest of what it was in that is
 * still there; and once the opener goes while the overlay shows, such as when
 * a message sent moves its row to another list, the overlay takes the focus
 * where nothing else has it.
 */
export function useKeptFocus(opener: HTMLElement | null = null): RefCallback<HTMLElement> {
  useEffect(() => {
    if (opener == null) return;
    const around: HTMLElement[] = [];
    for (let element = opener.parentElement; element != null; element = element.parentElement) if (element.matches("[tabindex]")) around.push(element);
    return () => {
      if (document.activeElement !== document.body) return;
      [opener, ...around].find(({ isConnected }) => isConnected)?.focus({ preventScroll: true });
    };
  }, [opener]);
  return useCallback((overlay) => (overlay == null ? undefined : keepFocus(overlay, opener)), [opener]);
}
