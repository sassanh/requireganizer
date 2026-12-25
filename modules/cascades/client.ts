import { observable, runInAction } from "mobx";

import type { FocusPlace, MovedFocus } from "history";
import type { ThreadRulesOf } from "modules";

import type { CascadesHostApi, CascadesHostEvent } from "./host";
import type { ThreadPlace } from "./record";
import { type CascadeReasons, type CascadesView, EMPTY_CASCADES_VIEW, type ReachedThread, rulesOfView } from "./view";

/** How a client sends one of Cascades' calls to its host. */
export type CascadesRequest = <Name extends keyof CascadesHostApi>(name: Name, ...args: Parameters<CascadesHostApi[Name]>) => Promise<Awaited<ReturnType<CascadesHostApi[Name]>>>;

/** Carries out an action the host refuses until the spec owner confirms what it concerns, asking them; rejects when they give it up. */
export type ConfirmedSend = <Value>(action: string, send: (confirmed?: string[]) => Promise<Value>) => Promise<Value>;

/** The key of what the spec owner confirms to exit going through a cascade, for a move in the history that changes what is outside it. */
export const EXITS_GOING_THROUGH = "exits going through";

/** Going through a cascade, as the page gives it to its client. */
export interface PageGoingThrough {
  /** The thread whose cascade the spec owner goes through; null for none. */
  place: ThreadPlace | null;
  /** Exit going through it, leaving the page where it is. */
  exit(): void;
  /** Show where a move in the history puts the focus, in what is gone through. */
  show(focus: MovedFocus): void;
}

/**
 * Cascades as a client of a project host holds it: the view the host sends,
 * the rules the client's project stores follow, read from it, and the spec
 * owner's actions on cascades.
 */
export class CascadesClient {
  /** Observable, so that the rules the client's project stores read from it follow it. */
  private readonly box = observable.box<CascadesView>(EMPTY_CASCADES_VIEW, { deep: false });
  private confirmed: ConfirmedSend = (_action, send) => send();
  private parkOffer: ((threads: readonly ReachedThread[]) => void) | null = null;
  private goingThrough: PageGoingThrough | null = null;

  constructor(
    private readonly request: CascadesRequest,
    /** Tell the client's subscribers that the view changed. */
    private readonly changed: () => void,
  ) {}

  getView = (): CascadesView => this.box.get();

  /** The rules every project store the client makes follows, from the view. */
  readonly threadRules: ThreadRulesOf = () => rulesOfView(() => this.box.get());

  receive(event: CascadesHostEvent): void {
    runInAction(() => this.box.set(event.view));
    this.changed();
  }

  /** Let actions that concern threads agents have be confirmed by the spec owner first. */
  setGate(confirmed: ConfirmedSend): void {
    this.confirmed = confirmed;
  }

  /** Let the page offer to park, in one step, the threads whose Holds a change of the spec owner's reached; null for none. */
  setParkOffer(offer: ((threads: readonly ReachedThread[]) => void) | null): void {
    this.parkOffer = offer;
  }

  /** A change of the spec owner's was refused for what these threads' cascades hold: offer to park them, where the page can. */
  offerToPark(threads: readonly ReachedThread[]): void {
    this.parkOffer?.(threads);
  }

  /** Let the page say what the spec owner goes through; null for a page that is gone. */
  setGoingThrough(goingThrough: PageGoingThrough | null): void {
    this.goingThrough = goingThrough;
  }

  /** The thread whose cascade the spec owner goes through; null for none. */
  get goneThrough(): ThreadPlace | null {
    return this.goingThrough?.place ?? null;
  }

  /**
   * Send a move in the history with what the spec owner confirmed of it: with
   * the exit from going through a cascade among that, the page exits it once
   * the host has made the move, so a refused one leaves the page as it was.
   */
  sendMove = async <Value>(confirmed: readonly string[] | undefined, send: () => Promise<Value>): Promise<Value> => {
    const value = await send();
    if (confirmed?.includes(EXITS_GOING_THROUGH) === true) this.goingThrough?.exit();
    return value;
  };

  /** Where the focus goes after undo or redo, for the page to show; null to leave it, as while a cascade is gone through, which shows it itself. */
  placeOfFocus = (focus: MovedFocus | null): FocusPlace | null => {
    if (focus == null || this.goneThrough == null) return focus?.place ?? null;
    this.goingThrough!.show(focus);
    return null;
  };

  parkThreads = (places: ThreadPlace[]): Promise<void> => this.confirmed("park", (confirmed) => this.request("parkThreads", places, confirmed));

  unparkThread = (scopeId: string, threadId: string): Promise<ReachedThread[]> => this.confirmed("unpark", (confirmed) => this.request("unparkThread", scopeId, threadId, confirmed));

  decideParkRequest = (scopeId: string, threadId: string, requestId: string, how: "approved" | "declined"): Promise<void> =>
    this.confirmed(how === "approved" ? "park" : "decline the request", (confirmed) => this.request("decideParkRequest", scopeId, threadId, requestId, how, confirmed));

  dismissNote = (scopeId: string, threadId: string, noteId: string): Promise<void> => this.request("dismissNote", scopeId, threadId, noteId);

  readCascadeReasons = (scopeId: string, threadId: string): Promise<CascadeReasons> => this.request("readCascadeReasons", scopeId, threadId);
}
