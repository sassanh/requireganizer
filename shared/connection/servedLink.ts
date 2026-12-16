import { parseClientMessage } from "./messages";
import { FrameJoiner, framesOfParts, jsonStringParts, PIECE_LENGTH } from "./pieces";
import type { HostEndpoint, HostLink, HostMessage } from "./protocol";

/** The part of a socket a served host link uses, which a server's WebSocket and a Durable Object's both provide. */
export interface LinkTransport {
  send(data: string): void;
  close(code: number, reason: string): void;
}

/** What a host link served over a transport takes from the socket it is served on. */
export interface ServedHostLink {
  /** A message the client sent. */
  message(data: string): void;
  /** The client's socket closed; the host stops sending to it. */
  close(): void;
}

/**
 * The text of a host message, in parts. An answer whose value is a long
 * string, such as a whole project's export, goes with that string escaped a
 * stretch at a time, rather than as one string holding an escaped copy of it
 * beside the string itself, which a Durable Object has no memory for.
 */
function* messageParts(message: HostMessage): Generator<string> {
  if (message.type !== "response" || !message.ok || typeof message.value !== "string" || message.value.length <= PIECE_LENGTH) {
    yield JSON.stringify(message);
    return;
  }
  // The answer with a stand-in for its value, which no other part of it can hold, split where the value goes.
  const standIn = `\u0000${crypto.randomUUID()}`;
  const [before, after] = JSON.stringify({ ...message, value: standIn }).split(JSON.stringify(standIn));
  yield before!;
  yield* jsonStringParts(message.value);
  yield after!;
}

/** The close code for a message that is not a request. */
const UNREADABLE_MESSAGE = 1007;

/** The close code for a link the host ends on its own, which the client connects again after, as after a lost connection. */
const ENDED_BY_HOST = 1000;

/**
 * Serve a host to one client over a socket: the client's messages reach the
 * host, and the host's messages the client, as JSON. A message that is not a
 * request ends the connection, since the client and the host can no longer
 * agree on what they are saying. A message too long for one frame goes in
 * pieces, each way. The host may end the link, which closes the socket.
 */
export function serveHostLink(transport: LinkTransport, host: HostEndpoint): ServedHostLink {
  const link: HostLink = host.connect(
    (message) => {
      for (const frame of framesOfParts(messageParts(message))) transport.send(frame);
    },
    { end: () => transport.close(ENDED_BY_HOST, "The project host ended the connection.") },
  );
  const joiner = new FrameJoiner();
  return {
    message(data) {
      let wire: string | null;
      try {
        wire = joiner.receive(data);
      } catch {
        wire = "";
      }
      if (wire == null) return;
      const message = parseClientMessage(wire);
      if (message == null) {
        transport.close(UNREADABLE_MESSAGE, "A message was not a request.");
        return;
      }
      link.receive(message);
    },
    close: () => link.close(),
  };
}
