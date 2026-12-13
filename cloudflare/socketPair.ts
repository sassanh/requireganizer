// The Workers runtime's WebSocket pair and the answer that upgrades to it.
// Only the deployment's Durable Object imports this file, and it imports the
// types package for its types alone: a page connects with the browser's own
// WebSocket, which the DOM's types describe, and the runtime's types describe
// the socket on the host's side.
import type { WebSocket as HostedWebSocket, WebSocketPair as HostedWebSocketPair } from "@cloudflare/workers-types/index";

/** The runtime's socket pair, which its type package describes as a value. */
declare const WebSocketPair: typeof HostedWebSocketPair;

/** The two ends of a socket the runtime pairs: the page's, and the one the host serves. */
export function socketPair(): [HostedWebSocket, HostedWebSocket] {
  const pair = new WebSocketPair();
  return [pair[0], pair[1]];
}

/** The answer that hands a page the other end of its pair. */
export function upgraded(client: HostedWebSocket): Response {
  // The runtime's answers take the socket as `webSocket`, which the DOM's type does not name.
  return new Response(null, { status: 101, webSocket: client } as unknown as ResponseInit);
}
