import assert from "node:assert/strict";
import { before, describe, it } from "node:test";

import { registerDomGlobals } from "./support/domGlobals";

type LandOnCard = typeof import("../modules/workflow/ui/landOnCard").landOnCard;
type LandingClock = import("../modules/workflow/ui/landOnCard").LandingClock;

let landOnCard: LandOnCard;

before(async () => {
  await registerDomGlobals();
  ({ landOnCard } = await import("../modules/workflow/ui/landOnCard"));
});

const PLACEHOLDER = 240;
const CONTAINER_TOP = 100;
const CONTAINER_HEIGHT = 600;
const GAP = 12;

/**
 * A register laid out by hand: cards one under another, each a placeholder
 * until it shows its content, in a container that scrolls. A frame step
 * runs the landing's frame, then the cards that come near the part on
 * screen and the next waiting ones show their content, as the register's
 * schedule does, and the landing hears of each change of size.
 */
function register(count: number, contentHeight: (index: number) => number) {
  const heights = Array.from({ length: count }, () => PLACEHOLDER);
  const shown = Array.from({ length: count }, () => false);
  const container = document.createElement("div");
  const list = document.createElement("div");
  container.appendChild(list);
  document.body.appendChild(container);
  let scrollTop = 0;
  const total = () => heights.reduce((sum, height) => sum + height + GAP, 0);
  const topOf = (index: number) => heights.slice(0, index).reduce((sum, height) => sum + height + GAP, 0);
  Object.defineProperty(container, "scrollTop", {
    get: () => scrollTop,
    set: (value: number) => {
      scrollTop = Math.round(Math.max(0, Math.min(total() - CONTAINER_HEIGHT, value)));
    },
  });
  container.getBoundingClientRect = () => ({ top: CONTAINER_TOP, bottom: CONTAINER_TOP + CONTAINER_HEIGHT }) as DOMRect;
  const cards = heights.map((_, index) => {
    const card = document.createElement("div");
    list.appendChild(card);
    card.getBoundingClientRect = () => {
      const top = CONTAINER_TOP + topOf(index) - scrollTop;
      return { top, bottom: top + heights[index] } as DOMRect;
    };
    return card;
  });
  const show = (index: number) => {
    if (shown[index]) return false;
    shown[index] = true;
    heights[index] = contentHeight(index);
    return true;
  };

  let time = 0;
  let pending: (() => void) | null = null;
  let sizesChanged: (() => void) | null = null;
  const clock: LandingClock = {
    now: () => time,
    frame: (step) => {
      pending = step;
      return 1;
    },
    cancelFrame: () => {
      pending = null;
    },
    observeSizes: (_, changed) => {
      sizesChanged = changed;
      return () => {
        sizesChanged = null;
      };
    },
  };
  /** One frame of 16ms: the landing's step, then the cards near the screen and the two next waiting show, and sizes are told. */
  const tick = (fill = true) => {
    time += 16;
    const step = pending;
    pending = null;
    step?.();
    if (!fill) return;
    let changed = false;
    for (let index = 0; index < count; index += 1) {
      const top = topOf(index) - scrollTop;
      if (top + heights[index] > -CONTAINER_HEIGHT && top < 2 * CONTAINER_HEIGHT) changed = show(index) || changed;
    }
    let idle = 0;
    for (let index = 0; index < count && idle < 2; index += 1) {
      if (show(index)) {
        changed = true;
        idle += 1;
      }
    }
    if (changed) sizesChanged?.();
  };
  const wanted = (card: HTMLElement) => () => {
    const top = CONTAINER_TOP + 16;
    const bottom = CONTAINER_TOP + CONTAINER_HEIGHT - 16;
    const rect = card.getBoundingClientRect();
    if (rect.top < top) return rect.top - top;
    if (rect.bottom > bottom) return Math.min(rect.bottom - bottom, rect.top - top);
    return 0;
  };
  return { cards, clock, tick, show, wanted, container, offsetOf: (index: number) => cards[index].getBoundingClientRect().top - CONTAINER_TOP, heightOf: (index: number) => heights[index], allShown: () => shown.every(Boolean), isMoving: () => pending != null };
}

describe("landing on a card", () => {
  it("ends with the card in view though cards above it change their height on the way", () => {
    const page = register(60, (index) => 100 + (index % 3) * 40);
    const target = 30;
    for (let index = target - 2; index < target + 8; index += 1) page.show(index);
    landOnCard(page.container, page.cards[target], page.wanted(page.cards[target]), true, page.clock);
    for (let frame = 0; frame < 40; frame += 1) page.tick();
    const top = page.offsetOf(target);
    assert.ok(top >= 16 && top + page.heightOf(target) <= CONTAINER_HEIGHT - 16 + 1, `the card is at ${top}`);
  });

  it("keeps the card where it landed while the cards above it go on showing their content", () => {
    const page = register(80, (index) => 90 + (index % 4) * 30);
    const target = 50;
    for (let index = target - 2; index < target + 8; index += 1) page.show(index);
    landOnCard(page.container, page.cards[target], page.wanted(page.cards[target]), true, page.clock);
    for (let frame = 0; frame < 40; frame += 1) page.tick();
    const landed = page.offsetOf(target);
    while (!page.allShown()) page.tick();
    assert.equal(page.offsetOf(target), landed);
  });

  it("lands at once, in the same place, without smooth scrolling", () => {
    const page = register(60, () => 130);
    const target = 25;
    for (let index = target - 2; index < target + 8; index += 1) page.show(index);
    landOnCard(page.container, page.cards[target], page.wanted(page.cards[target]), false, page.clock);
    assert.equal(page.isMoving(), false);
    const landed = page.offsetOf(target);
    assert.ok(landed >= 16 && landed + page.heightOf(target) <= CONTAINER_HEIGHT - 16 + 1, `the card is at ${landed}`);
    while (!page.allShown()) page.tick();
    assert.equal(page.offsetOf(target), landed);
  });

  it("stops keeping the card once the person scrolls the register", () => {
    const page = register(60, () => 110);
    const target = 40;
    for (let index = target - 2; index < target + 8; index += 1) page.show(index);
    landOnCard(page.container, page.cards[target], page.wanted(page.cards[target]), true, page.clock);
    page.tick(false);
    // happy-dom takes only its own events.
    const { Event: PageEvent } = document.defaultView as unknown as { Event: typeof Event };
    page.container.dispatchEvent(new PageEvent("wheel"));
    assert.equal(page.isMoving(), false);
    const before = page.offsetOf(target);
    while (!page.allShown()) page.tick();
    assert.notEqual(page.offsetOf(target), before);
  });
});
