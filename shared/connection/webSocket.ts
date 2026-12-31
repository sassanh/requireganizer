import { FrameJoiner, framesOf } from "./pieces";
import {
  type ClientConnection,
  type ClientConnectionListener,
  type ClientMessage,
  type HostMessage,
  LINK_CLOSE_CODES,
  LINK_PATH,
  LINK_PROJECT_PARAMETER,
  LINK_TRY_AGAIN_PARAMETER,
  type LinkClosed,
  PROTOCOL_VERSION,
  type ServerStop,
} from "./protocol";

/** How often the share of a message that has left is read while it goes. */
const SENT_CHECK_MS = 100;

/** The UTF-8 bytes a frame takes, which is what a socket's buffer counts. */
function utf8Length(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) {
      // A pair of code units is one character of four bytes.
      bytes += 4;
      index += 1;
    } else bytes += 3;
  }
  return bytes;
}

const LOST: LinkClosed = {
  retry: true,
  message: "The connection to the project server was lost. Reconnecting…",
};

/** What a server's stop is, for the spec owner and their agents alike. */
export function stopText({ starts, minutes }: ServerStop): string {
  return `The project's server started ${starts} times within ${minutes === 1 ? "a minute" : `${minutes} minutes`}, so it probably keeps crashing, and it no longer opens the project by itself. What was saved is kept.`;
}

/** The stop a close's reason carries; null for a reason that carries none. */
function stopOf(reason: string): ServerStop | null {
  try {
    return JSON.parse(reason) as ServerStop | null;
  } catch {
    return null;
  }
}

/** What a close the client did not ask for means for the person using the page. */
export function linkClosedFor(code: number, reason = ""): LinkClosed {
  switch (code) {
    case LINK_CLOSE_CODES.outdated:
      return {
        retry: false,
        message: "The project server was updated. Reload this page.",
      };
    case LINK_CLOSE_CODES.missing:
      return {
        retry: false,
        missing: true,
        message: "This project no longer exists.",
      };
    case LINK_CLOSE_CODES.refused:
      return {
        retry: false,
        message: "The project server no longer accepts this page. Reload it.",
      };
    case LINK_CLOSE_CODES.stopped: {
      const stop = stopOf(reason);
      return { retry: false, stopped: true, message: stop == null ? "The project's server is stopped." : stopText(stop) };
    }
    default:
      return LOST;
  }
}

/**
 * The address of the link a server serves alongside the page at `pageUrl`,
 * naming `projectId` for a host that serves each project at a link of its own;
 * with `tryAgain`, the link that opens the project of a stopped server again.
 */
export function linkUrlFor(pageUrl: string, projectId: string | null = null, options: { tryAgain?: boolean } = {}): string {
  const url = new URL(LINK_PATH, pageUrl);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  const query = new URLSearchParams({ protocol: String(PROTOCOL_VERSION) });
  if (projectId != null) query.set(LINK_PROJECT_PARAMETER, projectId);
  if (options.tryAgain === true) query.set(LINK_TRY_AGAIN_PARAMETER, "1");
  url.search = query.toString();
  return url.toString();
}

/** The part of a WebSocket the link uses, which the browser's and Node's `ws` both provide. */
export interface LinkSocket {
  readonly readyState: number;
  readonly OPEN: number;
  /** The bytes sent and not yet handed to the network. */
  readonly bufferedAmount: number;
  send(data: string): void;
  close(code?: number): void;
  addEventListener(type: "open", listener: () => void): void;
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
  addEventListener(type: "close", listener: (event: { code: number; reason: string }) => void): void;
}

/**
 * Link a client to a host over a WebSocket. Messages sent before the socket
 * opens wait for it; a close the client did not ask for reaches subscribers
 * once, with whether connecting again can help. `open` makes the socket,
 * where the browser's WebSocket is not the one to use.
 */
export function connectWebSocket(
  url: string,
  open: (url: string) => LinkSocket = (address) => new WebSocket(address),
): ClientConnection {
  const socket = open(url);
  const listeners = new Set<ClientConnectionListener>();
  const waiting: { frames: string[]; onSent?: (fraction: number) => void }[] = [];
  const joiner = new FrameJoiner();
  /** The checks of how much of a message has left, stopped as the link ends. */
  const sentChecks = new Set<ReturnType<typeof setInterval>>();
  let ended = false;

  const stopSentChecks = () => {
    for (const check of sentChecks) clearInterval(check);
    sentChecks.clear();
  };

  /**
   * Send a message's frames; `onSent` hears the share of them that has left
   * the socket's buffer, which holds what was sent before them first.
   */
  const sendFrames = (frames: readonly string[], onSent?: (fraction: number) => void) => {
    if (onSent == null) {
      for (const frame of frames) socket.send(frame);
      return;
    }
    const before = socket.bufferedAmount;
    let total = 0;
    for (const frame of frames) {
      total += utf8Length(frame);
      socket.send(frame);
    }
    const report = (): boolean => {
      const gone = Math.max(0, before + total - socket.bufferedAmount);
      const ours = Math.min(total, Math.max(0, gone - before));
      onSent(total === 0 ? 1 : ours / total);
      return ours >= total;
    };
    if (report()) return;
    const check = setInterval(() => {
      if (!report()) return;
      clearInterval(check);
      sentChecks.delete(check);
    }, SENT_CHECK_MS);
    sentChecks.add(check);
  };

  const end = (reason: LinkClosed) => {
    if (ended) return;
    ended = true;
    stopSentChecks();
    const notified = [...listeners];
    listeners.clear();
    for (const listener of notified) listener.closed(reason);
  };

  socket.addEventListener("open", () => {
    for (const { frames, onSent } of waiting.splice(0)) sendFrames(frames, onSent);
  });
  socket.addEventListener("message", (event) => {
    if (ended) return;
    let message: HostMessage;
    try {
      if (typeof event.data !== "string") throw new Error("A frame was not text.");
      const wire = joiner.receive(event.data);
      if (wire == null) return;
      message = JSON.parse(wire) as HostMessage;
    } catch (error) {
      // What the frame was tells whoever looks at the console why the link ended.
      const data = event.data;
      console.error(
        "The project server sent a message this page cannot read.",
        typeof data === "string" ? `${data.length} characters, starting ${JSON.stringify(data.slice(0, 40))}` : typeof data,
        error,
      );
      socket.close();
      end({
        retry: false,
        message: "The project server sent a message this page cannot read. Reload this page.",
      });
      return;
    }
    for (const listener of listeners) listener.message(message);
  });
  socket.addEventListener("close", (event) => end(linkClosedFor(event.code, event.reason)));

  return {
    send(message: ClientMessage, onSent?: (fraction: number) => void): void {
      if (ended) throw new Error("The connection to the project host is closed.");
      const frames = framesOf(JSON.stringify(message));
      if (socket.readyState === socket.OPEN) sendFrames(frames, onSent);
      else waiting.push({ frames, onSent });
    },
    subscribe(listener: ClientConnectionListener): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    close(): void {
      if (ended) return;
      ended = true;
      stopSentChecks();
      listeners.clear();
      socket.close(1000);
    },
  };
}
