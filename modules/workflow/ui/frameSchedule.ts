"use client";

import { createContext, type RefObject, useContext, useEffect, useState } from "react";
import { flushSync } from "react-dom";

import { whenIdle } from "lib/idle";

import { NearView, useShownNearView } from "./nearView";

/** The height a frame takes until its content shows: about that of a unit of a few lines. */
export const FRAME_PLACEHOLDER_HEIGHT = 240;
/** No unit is shorter than this, so a window never shows more frames than its height holds of these. */
const SHORTEST_FRAME_HEIGHT = 120;
/** How long the frames still to show may keep the page busy at a time, and how many show together. */
const FILL_BUDGET_MS = 10;
const FILL_BATCH = 2;
/** The longest the next frames wait for the page to be idle. */
const FILL_WAIT_MS = 200;

/**
 * When each frame of a register shows its content. Showing the content of
 * hundreds of units at once keeps the page busy for long, so only the frames
 * a window can show do so from the start. A frame that comes near the part
 * of the register on screen shows its content then, and the others show theirs
 * a few at a time while the page is idle, until every frame shows it. Until
 * then a frame keeps a placeholder's height, so the register scrolls as a whole
 * from the start.
 */
export class FrameSchedule extends NearView {
  private readonly first: ReadonlySet<string>;
  private callOffFill: (() => void) | null = null;
  private filled = false;

  /**
   * `units` are the register's units in the order it shows them, and `revealed`
   * the unit the page is about to reveal, if any.
   */
  constructor(units: readonly string[], revealed: string | null) {
    super();
    const count = Math.ceil(window.innerHeight / SHORTEST_FRAME_HEIGHT) + 2;
    const from = Math.max(0, (revealed == null ? 0 : units.indexOf(revealed)) - 2);
    this.first = new Set(units.slice(from, from + count));
  }

  /** Whether a unit's frame shows its content from its first render. */
  startsShown(unitId: string): boolean {
    return this.filled || this.first.has(unitId);
  }

  /** Start showing frames as they come near the part of `root` on screen, and the others while the page is idle. */
  override start(root: Element): void {
    super.start(root);
    this.callOffFill = whenIdle(this.fill, FILL_WAIT_MS);
  }

  override watch(frame: Element, show: () => void): () => void {
    if (this.root != null) this.callOffFill ??= whenIdle(this.fill, FILL_WAIT_MS);
    return super.watch(frame, show);
  }

  /** Stop showing frames, such as once the register is left. */
  override stop(): void {
    super.stop();
    this.callOffFill?.();
    this.callOffFill = null;
  }

  private readonly fill = (): void => {
    this.callOffFill = null;
    const started = performance.now();
    while (this.waiting.size > 0 && performance.now() - started < FILL_BUDGET_MS) {
      // Rendered at once, so the time each batch took is known before the next starts.
      flushSync(() => {
        const frames = this.waiting.keys();
        for (let shown = 0; shown < FILL_BATCH; shown += 1) {
          const next = frames.next();
          if (next.done === true) break;
          this.show(next.value);
        }
      });
    }
    if (this.waiting.size > 0) this.callOffFill = whenIdle(this.fill, FILL_WAIT_MS);
    else this.filled = true;
  };
}

const frameScheduleContext = createContext<FrameSchedule | null>(null);

export const FrameScheduleProvider = frameScheduleContext.Provider;

/** Whether a unit's frame shows its content yet. Outside a schedule it always does. */
export function useFrameContentShown(unitId: string, frame: RefObject<Element | null>): boolean {
  const schedule = useContext(frameScheduleContext);
  return useShownNearView(schedule, frame, schedule?.startsShown(unitId) ?? true);
}

/**
 * Whether the page has been idle since `key` was first given, so a view can
 * show what is costly to work out once the rest of it shows; at once for null.
 */
export function useIdleSince(key: object | null): boolean {
  const [idleFor, setIdleFor] = useState<object | null>(null);
  useEffect(() => {
    if (key == null || idleFor === key) return;
    return whenIdle(() => setIdleFor(key), FILL_WAIT_MS);
  }, [key, idleFor]);
  return key == null || idleFor === key;
}
