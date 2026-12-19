"use client";

/** The shortest and longest a smooth move to a card takes; a longer way takes longer, within these. */
const SHORTEST_MOVE_MS = 200;
const LONGEST_MOVE_MS = 450;
/** Each pixel of the way adds this much to the move, between the two. */
const MS_PER_PIXEL = 0.1;

/** Fast at first and slowing down as it lands, as the browser's own smooth scroll does. */
const easeOut = (progress: number): number => 1 - (1 - progress) ** 3;

/** What a landing needs from the page, so a test can give its own. */
export interface LandingClock {
  now: () => number;
  frame: (step: () => void) => number;
  cancelFrame: (id: number) => void;
  observeSizes: (elements: readonly Element[], changed: () => void) => () => void;
}

const pageClock = (): LandingClock => ({
  now: () => performance.now(),
  frame: (step) => requestAnimationFrame(step),
  cancelFrame: (id) => cancelAnimationFrame(id),
  observeSizes: (elements, changed) => {
    const observer = new ResizeObserver(changed);
    for (const element of elements) observer.observe(element);
    return () => observer.disconnect();
  },
});

/**
 * Scroll `container` until `card` is where `wanted` says, and keep it there.
 * `wanted` tells, from where the card is now, how far the container is to
 * scroll for the card to be where it should be; 0 when it is.
 *
 * In a register most cards keep a placeholder's height until their content
 * shows, and a card shows its content once it comes near the part on screen
 * or the page is idle, so cards above the one to land on change their height
 * while the container scrolls and after. A scroll worked out once, to a fixed
 * offset, then ends where the card was, not where it is. So the move aims at
 * where the card is each frame, and every change of size inside the container
 * is made up for before the page draws it, keeping the card where it landed,
 * until the person scrolls, presses a key, clicks or touches the register
 * themselves, or the landing is stopped. Returns the way to stop it.
 */
export function landOnCard(container: HTMLElement, card: HTMLElement, wanted: () => number, smooth: boolean, clock: LandingClock = pageClock()): () => void {
  /** Where the card's top is, below the container's top, now. */
  const offset = () => card.getBoundingClientRect().top - container.getBoundingClientRect().top;
  /** Where the card's top is to end. */
  const target = offset() - wanted();
  const duration = smooth ? Math.min(LONGEST_MOVE_MS, Math.max(SHORTEST_MOVE_MS, Math.abs(target - offset()) * MS_PER_PIXEL)) : 0;
  const started = clock.now();
  /** The part of the move done, as the easing measures it. */
  let done = 0;
  /** Where the card was put last, and the container's scroll then, so a change of either the landing did not make is seen. */
  let held = offset();
  let scrolled = container.scrollTop;
  let frame: number | null = null;
  let stopped = false;

  const scrollBy = (by: number) => {
    if (Math.abs(by) >= 0.5) container.scrollTop += by;
    held = offset();
    scrolled = container.scrollTop;
  };

  const step = () => {
    frame = null;
    if (!card.isConnected) return stop();
    const progress = duration === 0 ? 1 : Math.min(1, (clock.now() - started) / duration);
    const eased = easeOut(progress);
    // Of the way still to go, the part this frame covers: all of it in the last frame, wherever the card is by then.
    const part = done >= 1 ? 1 : (eased - done) / (1 - done);
    done = eased;
    scrollBy((offset() - target) * part);
    if (progress < 1) frame = clock.frame(step);
  };

  // A card moved by a change of size anywhere in the container is put back where the landing left it.
  const keep = () => {
    if (stopped) return;
    if (!card.isConnected) return stop();
    scrollBy(offset() - held);
  };

  // A scroll the landing did not make, such as the browser's own anchoring, moves the place the card is kept at with it.
  const onScroll = () => {
    if (Math.abs(container.scrollTop - scrolled) < 1) return;
    held = offset();
    scrolled = container.scrollTop;
  };

  const stopObserving = clock.observeSizes([container, ...Array.from(container.children)], keep);
  const personActs = () => stop();
  const personEvents = ["wheel", "touchstart", "pointerdown"] as const;
  for (const name of personEvents) container.addEventListener(name, personActs, { passive: true });
  window.addEventListener("keydown", personActs);
  container.addEventListener("scroll", onScroll, { passive: true });

  function stop() {
    if (stopped) return;
    stopped = true;
    if (frame != null) clock.cancelFrame(frame);
    frame = null;
    stopObserving();
    for (const name of personEvents) container.removeEventListener(name, personActs);
    window.removeEventListener("keydown", personActs);
    container.removeEventListener("scroll", onScroll);
  }

  step();
  return stop;
}
