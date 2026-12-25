/** A modal that is open, on top of any other: MUI hides those under it, and all else that is behind it when it opens, from assistive technology. */
const TOP_MODAL = '.MuiModal-root:not([aria-hidden="true"])';

/** What was last to take the focus once the modals over it are closed, stops waiting for them; null while nothing waits. */
let stopWaiting: (() => void) | null = null;

/**
 * Give an element of the page the focus. While a modal lies over it, such as
 * a confirmation, the keys are the modal's, so the element takes the focus
 * once the modal is closed, unless another one was given it meanwhile.
 */
export function giveFocus(element: HTMLElement | null | undefined, options?: FocusOptions): void {
  if (element == null) return;
  stopWaiting?.();
  stopWaiting = null;
  const modal = document.querySelector(TOP_MODAL);
  const hidden = element.closest('[aria-hidden="true"]');
  if (hidden == null && (modal == null || modal.contains(element))) {
    element.focus(options);
    return;
  }
  // Closed, a modal leaves the page, and what was hidden behind it shows again.
  const closing = new MutationObserver(() => giveFocus(element, options));
  closing.observe(document.body, { childList: true });
  if (hidden != null) closing.observe(hidden, { attributes: true, attributeFilter: ["aria-hidden"] });
  stopWaiting = () => closing.disconnect();
}
