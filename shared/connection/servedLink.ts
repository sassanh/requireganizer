import { parseClientMessage } from "./messages";
import { FrameJoiner, framesOf } from "./pieces";
import type { HostEndpoint, HostLink } from "./protocol";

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

/** The close code for a message that is not a request. */
const UNREADABLE_MESSAGE = 1007;

/**
 * Serve a host to one client over a socket: the client's messages reach the
 * host, and the host's messages the client, as JSON. A message that is not a
 * request ends the connection, since the client and the host can no longer
 * agree on what they are saying. A message too long for one frame goes in
 * pieces, each way.
 */
export function serveHostLink(transport: LinkTransport, host: HostEndpoint): ServedHostLink {
  const link: HostLink = host.connect((message) => {
    for (const frame of framesOf(JSON.stringify(message))) transport.send(frame);
  });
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
