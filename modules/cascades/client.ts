import { observable, runInAction } from "mobx";

import type { ThreadRulesOf } from "modules";

import type { CascadesHostApi, CascadesHostEvent } from "./host";
import type { ThreadPlace } from "./record";
import { type CascadeReasons, type CascadesView, EMPTY_CASCADES_VIEW, type ReachedThread, rulesOfView } from "./view";

/** How a client sends one of Cascades' calls to its host. */
export type CascadesRequest = <Name extends keyof CascadesHostApi>(name: Name, ...args: Parameters<CascadesHostApi[Name]>) => Promise<Awaited<ReturnType<CascadesHostApi[Name]>>>;

/** Carries out an action the host refuses until the spec owner confirms what it concerns, asking them; rejects when they give it up. */
export type ConfirmedSend = <Value>(action: string, send: (confirmed?: string[]) => Promise<Value>) => Promise<Value>;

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

  parkThreads = (places: ThreadPlace[]): Promise<void> => this.confirmed("park", (confirmed) => this.request("parkThreads", places, confirmed));

  unparkThread = (scopeId: string, threadId: string): Promise<ReachedThread[]> => this.confirmed("unpark", (confirmed) => this.request("unparkThread", scopeId, threadId, confirmed));

  decideParkRequest = (scopeId: string, threadId: string, requestId: string, how: "approved" | "declined"): Promise<void> =>
    this.confirmed(how === "approved" ? "park" : "decline the request", (confirmed) => this.request("decideParkRequest", scopeId, threadId, requestId, how, confirmed));

  dismissNote = (scopeId: string, threadId: string, noteId: string): Promise<void> => this.request("dismissNote", scopeId, threadId, noteId);

  readCascadeReasons = (scopeId: string, threadId: string): Promise<CascadeReasons> => this.request("readCascadeReasons", scopeId, threadId);

  markRegisterDone = (scopeId: string, threadId: string, at: { scopeId: string; register: string }, done: boolean): Promise<void> => this.request("markRegisterDone", scopeId, threadId, at, done);
}
