import type { FocusPlace } from "history";

/**
 * A request to show a place of the project in its module and register with the
 * focus on it, from wherever the page is: after undo or redo, at a mark of a
 * preview, for an offer from the coding agent, or for a thread waiting for
 * an agent. With `leavePreview`, the page shows the project now first. With
 * `message`, the thread at the place opens with the focus on that message.
 * With `keepsFocus`, what has the focus keeps it while it is there, such as the
 * thread undo was asked for in.
 */
export interface PlaceRequest {
  place: FocusPlace;
  leavePreview: boolean;
  message: { threadId: string; index: number } | null;
  keepsFocus: boolean;
}

/** That a place was asked for, as the page showing it is told beside its address. */
export type AskedPlace = Pick<PlaceRequest, "keepsFocus">;

const listeners = new Set<(request: PlaceRequest) => void>();

/** Ask the page showing the project to show a place, focused unless the focus is kept where it is. */
export function requestPlace(place: FocusPlace, options: Partial<Omit<PlaceRequest, "place">> = {}): void {
  const request = { place, leavePreview: options.leavePreview ?? false, message: options.message ?? null, keepsFocus: options.keepsFocus ?? false };
  for (const listener of listeners) listener(request);
}

/** Show each place requested; returns a function that stops. */
export function subscribePlaceRequests(listener: (request: PlaceRequest) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

let shown: FocusPlace | null = null;

/** Where the page shows the focus now, in the project now or in a preview, as the register shown says; null while the list of modules shows. */
export function shownFocus(): FocusPlace | null {
  return shown;
}

export function noteShownFocus(place: FocusPlace | null): void {
  shown = place;
}
