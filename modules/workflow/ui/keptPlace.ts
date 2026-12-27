/** How far from its end, in pixels, a scroller still counts as at it, as its heights come rounded. */
const END_SLACK = 2;

/** The place a scroller keeps while what it shows, or its own height, changes. */
export interface KeptPlace {
  /** Go to the end, and stay there. */
  toEnd: (behavior: ScrollBehavior) => void;
  /** Say that the page is about to scroll to an element, which leaves the end when the element is above what is in view there. */
  goingTo: (element: Element) => void;
  /** Keep what is in view where it is from now on, also at the end, such as while the spec owner unfolds something there. */
  keepView: () => void;
  /** Put the place back now, where the page cannot wait for that. */
  restore: () => void;
  stop: () => void;
}

/**
 * Keep the place of `scroller` while its `content` or the scroller itself
 * changes height, before the page draws the change. It is either at its end,
 * and stays there, or above it, and what is in view stays where it is: the
 * first of the elements `anchors` selects that is in view. Only scrolling up,
 * going to an element above and `keepView` leave the end, and scrolling down to
 * it is being there again. Some browsers keep what is in view by themselves and some
 * don't, so the scroller is to have their own way off, by
 * `overflow-anchor: none`.
 */
export function keepPlace(scroller: HTMLElement, content: HTMLElement, anchors: string): KeptPlace {
  let atEnd = false;
  /** How the page goes to the end: smoothly only while on its way to a new message. */
  let behaviorToEnd: ScrollBehavior = "auto";
  /** What is in view above the end, and how far below the scroller's top. */
  let kept: { element: Element; top: number } | null = null;
  let noted = { top: 0, contentHeight: 0, height: 0 };

  const isEndInView = () => scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= END_SLACK;
  const topOf = (element: Element) => element.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
  const note = () => {
    noted = { top: scroller.scrollTop, contentHeight: scroller.scrollHeight, height: scroller.clientHeight };
    if (atEnd) {
      kept = null;
      if (isEndInView()) behaviorToEnd = "auto";
      return;
    }
    const edge = scroller.getBoundingClientRect().top;
    const element = [...content.querySelectorAll(anchors)].find((each) => each.getBoundingClientRect().bottom > edge);
    kept = element == null ? null : { element, top: topOf(element) };
  };
  const toEnd = (behavior: ScrollBehavior) => {
    atEnd = true;
    behaviorToEnd = behavior;
    scroller.scrollTo({ top: scroller.scrollHeight, behavior });
    note();
  };
  const restore = () => {
    if (atEnd) {
      toEnd(behaviorToEnd);
      return;
    }
    const moved = kept?.element.isConnected === true ? topOf(kept.element) - kept.top : 0;
    // Scrolled only when something did move, as this ends a smooth scroll that is on its way.
    if (Math.abs(moved) >= 0.5) scroller.scrollTop += moved;
    note();
  };
  const scrolled = () => {
    const by = scroller.scrollTop - noted.top;
    if (by > 0 && isEndInView()) atEnd = true;
    if (scroller.scrollHeight !== noted.contentHeight || scroller.clientHeight !== noted.height) {
      // A height changed too, which may be all that moved the scroller, so this doesn't leave the end; above it, what is in view moves by the scroll alone.
      if (kept != null) kept.top -= by;
      restore();
      return;
    }
    if (by < 0 && !isEndInView()) atEnd = false;
    note();
  };
  const goingTo = (element: Element) => {
    scrolled();
    const view = scroller.getBoundingClientRect();
    const box = element.getBoundingClientRect();
    // How far up the page scrolls to show all of the element, or as much of it as fits.
    if (Math.min(view.top - box.top, view.bottom - box.bottom) > END_SLACK) atEnd = false;
    // The element itself stays in place until the page has scrolled, as its own content may show first.
    if (!atEnd) kept = { element, top: topOf(element) };
  };
  const keepView = () => {
    atEnd = false;
    note();
  };

  const observer = new ResizeObserver(restore);
  note();
  observer.observe(content);
  observer.observe(scroller);
  scroller.addEventListener("scroll", scrolled, { passive: true });
  return {
    toEnd,
    goingTo,
    keepView,
    restore,
    stop: () => {
      observer.disconnect();
      scroller.removeEventListener("scroll", scrolled);
    },
  };
}
