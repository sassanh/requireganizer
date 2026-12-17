import { getUserFacingErrorText, UnitText } from "lib/errors";

/**
 * Transient action confirmations ("Copied to clipboard", "Approved").
 * Fired from anywhere — including module-level shortcut actions with no
 * store access — and shown by the single Notices host at the app shell.
 */
export type NoticeSeverity = "success" | "error";

export interface Notice {
  id: number;
  message: string;
  /** The message with the units it names, each shown as the unit's chip; null for one that names none. */
  text: UnitText | null;
  severity: NoticeSeverity;
}

let nextId = 0;
const listeners = new Set<(notice: Notice) => void>();

export function notify(
  message: string | UnitText,
  severity: NoticeSeverity = "success",
): void {
  const notice = { id: nextId++, message: String(message), text: message instanceof UnitText ? message : null, severity };
  listeners.forEach((listener) => listener(notice));
}

export function subscribeNotices(
  listener: (notice: Notice) => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Tell the person why a call failed: its message, with the units it names, or `fallback`. */
export function notifyFailure(error: unknown, fallback: string): void {
  notify(getUserFacingErrorText(error, fallback), "error");
}

/** Carry out a call, telling the person why it failed, if it does. */
export function attempt(call: () => Promise<unknown>, fallback: string): void {
  call().catch((error: unknown) => notifyFailure(error, fallback));
}
