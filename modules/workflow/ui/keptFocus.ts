import { type RefCallback, useEffect } from "react";

/** How often an overlay looks whether the focus is lost, in milliseconds: not every browser has an event for it. */
const LOOK_EVERY_MS = 50;

/** What last had the focus in the overlays that keep it, and which of them it was in. */
let last: { overlay: HTMLElement; element: Element } | null = null;

/** Whether an element can no longer have the focus: it left the page, or it is disabled. */
function isGone(element: Element): boolean {
  return !element.isConnected || element.matches(":disabled");
}

const keepFocus: RefCallback<HTMLElement> = (overlay) => {
  if (overlay == null) return undefined;
  const onFocusIn = (event: FocusEvent) => {
    if (event.target instanceof Element) last = { overlay, element: event.target };
  };
  const look = () => {
    if (document.activeElement === document.body && last?.overlay === overlay && isGone(last.element)) overlay.focus({ preventScroll: true });
  };
  overlay.addEventListener("focusin", onFocusIn);
  const looking = window.setInterval(look, LOOK_EVERY_MS);
  return () => {
    overlay.removeEventListener("focusin", onFocusIn);
    window.clearInterval(looking);
    if (last?.overlay === overlay) last = null;
  };
};

/**
 * Keeps the focus in an overlay, where Escape closes it: when what had the
 * focus goes away, such as a button whose action is done, the overlay takes
 * it. The overlay is the element given the returned ref, and must be able to
 * take the focus. The focus stays where it is when something else has it.
 *
 * For an overlay that does not give the focus back itself, `opener` is what
 * opened it: once the overlay closes, however it closes, such as when a
 * message sent moves its row to another list, the focus goes to the opener
 * or, where that is gone too, to what it was in.
 */
export function useKeptFocus(opener: HTMLElement | null = null): RefCallback<HTMLElement> {
  useEffect(() => {
    if (opener == null) return;
    const around = opener.parentElement?.closest<HTMLElement>("[tabindex]");
    return () => {
      if (document.activeElement !== document.body) return;
      (opener.isConnected ? opener : around)?.focus({ preventScroll: true });
    };
  }, [opener]);
  return keepFocus;
}
