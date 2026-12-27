"use client";

import { type RefObject, useLayoutEffect, useState } from "react";
import { flushSync } from "react-dom";

import { autoScrollBehavior } from "lib/scroll";

import type { KeptPlace } from "./keptPlace";

/** Which view each scroller's elements wait in. */
const scrolledIn = new WeakMap<Element, NearView>();

/**
 * The elements of a scroller whose costly content is still to show, each
 * showing it once it comes near the part of the scroller on screen.
 */
export class NearView {
  /** The elements whose content is still to show, in the order they are on the page. */
  protected readonly waiting = new Map<Element, () => void>();
  /** What adds the elements that are not on the page yet. */
  private readonly heldBack = new Set<() => void>();
  private observer: IntersectionObserver | null = null;
  private place: KeptPlace | null = null;
  /** What the elements scroll in, from when showing them starts until it stops. */
  protected root: Element | null = null;

  /**
   * Start showing elements as they come near the part of `root`, the element
   * they scroll in, that is on screen. Elements are watched from their first
   * render, before `root` is there, so showing starts once it is.
   * `place` is the place `root` keeps while its elements change height; null
   * where it keeps none.
   */
  start(root: Element, place: KeptPlace | null = null): void {
    this.root = root;
    this.place = place;
    scrolledIn.set(root, this);
    this.observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) this.show(entry.target);
        }
      },
      // A window's height around the part on screen, so scrolling meets content, not what stands for it.
      { root, rootMargin: "100% 0px" },
    );
    for (const element of this.waiting.keys()) this.observer.observe(element);
  }

  /** Call `show` once the element is to show its content; returns the way to stop waiting for it. */
  watch(element: Element, show: () => void): () => void {
    this.waiting.set(element, show);
    this.observer?.observe(element);
    return () => this.forget(element);
  }

  /** Show an element's content now; whether it was still to show. */
  show(element: Element): boolean {
    const show = this.waiting.get(element);
    if (show == null) return false;
    this.forget(element);
    show();
    return true;
  }

  /** Show the content of an element that took the focus, which the page scrolls to. */
  showFocused(element: Element): void {
    if (this.waiting.has(element)) this.place?.goingTo(element);
    this.show(element);
  }

  /** Keep what is in view where it is while something there folds or unfolds. */
  keepView(): void {
    this.place?.keepView();
  }

  /** Say how to add elements that are not on the page yet; returns the way to stop, such as once they are. */
  holdBack(add: () => void): () => void {
    this.heldBack.add(add);
    return () => this.heldBack.delete(add);
  }

  /** Add every element that is not on the page yet, at once. */
  addHeldBack(): void {
    flushSync(() => {
      for (const add of this.heldBack) add();
    });
    this.place?.restore();
  }

  /** Show the content of an element the page is about to go to, and of those a window's height around it, at once. */
  showToGoTo(element: Element): void {
    const { top, bottom } = element.getBoundingClientRect();
    const margin = this.root?.clientHeight ?? 0;
    const around = this.between(top - margin, bottom + margin);
    flushSync(() => {
      for (const each of around) this.show(each);
      this.show(element);
    });
    this.place?.restore();
    this.place?.goingTo(element);
  }

  /** How the page scrolls to an element: as it does everywhere, or at once where content that shows on the way would change heights and end the move there. */
  scrollBehaviorTo(element: Element): ScrollBehavior {
    if (this.root == null) return autoScrollBehavior();
    const shown = this.root.getBoundingClientRect();
    const to = element.getBoundingClientRect();
    return this.between(Math.min(shown.top, to.top), Math.max(shown.bottom, to.bottom)).length > 0 ? "auto" : autoScrollBehavior();
  }

  /** Stop showing elements, such as once what they are in closes. */
  stop(): void {
    this.observer?.disconnect();
    this.observer = null;
    if (this.root != null) scrolledIn.delete(this.root);
    this.root = null;
    this.place = null;
    this.waiting.clear();
  }

  /** The elements still to show with a part between two heights of the window. */
  private between(top: number, bottom: number): Element[] {
    return [...this.waiting.keys()].filter((element) => {
      const box = element.getBoundingClientRect();
      return box.bottom > top && box.top < bottom;
    });
  }

  private forget(element: Element): void {
    this.waiting.delete(element);
    this.observer?.unobserve(element);
  }
}

/** Whether an element shows its costly content yet: from its first render with `startsShown` or outside a view, else once it comes near the part on screen. It stays shown. */
export function useShownNearView(nearView: NearView | null, element: RefObject<Element | null>, startsShown: boolean): boolean {
  const [shown, setShown] = useState(startsShown || nearView == null);
  useLayoutEffect(() => {
    if (shown || nearView == null || element.current == null) return;
    return nearView.watch(element.current, () => setShown(true));
  }, [shown, nearView, element]);
  return shown;
}

/** The view an element scrolls in; null for none. */
function nearViewOf(element: Element): NearView | null {
  for (let scroller = element.parentElement; scroller != null; scroller = scroller.parentElement) {
    const nearView = scrolledIn.get(scroller);
    if (nearView != null) return nearView;
  }
  return null;
}

/**
 * Make an element ready for the page to go to, with how it is to scroll
 * there: add it, where it is not on the page yet, and show its content and
 * that of those around it. `any` is an element that scrolls with it, and
 * `find` gives it once it is on the page; null when it never is.
 */
export async function readyToGoTo<Found extends Element>(any: Element | null, find: () => Found | null): Promise<{ element: Found; behavior: ScrollBehavior } | null> {
  // React renders at once below, which it allows only outside its own rendering and effects, where this may be called.
  await Promise.resolve();
  const nearView = any == null ? null : nearViewOf(any);
  if (nearView != null && find() == null) nearView.addHeldBack();
  const element = find();
  if (element == null) return null;
  if (nearView == null) return { element, behavior: autoScrollBehavior() };
  nearView.showToGoTo(element);
  return { element, behavior: nearView.scrollBehaviorTo(element) };
}
