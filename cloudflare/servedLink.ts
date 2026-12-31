import type { DurableObjectState, WebSocket as HostedWebSocket } from "@cloudflare/workers-types/index";

import { socketPair, upgraded } from "cloudflare/socketPair";
import { LINK_CLOSE_CODES, PROTOCOL_VERSION, serveHostLink, type LinkTransport, type ServerStop } from "connection";
import type { ProjectHost } from "project-host";

/** The close code for a connection that fails after the page reached the host. */
const INTERNAL_ERROR = 1011;

/** The ready state of a socket that is open, which the runtime gives only on its WebSocket class. */
const SOCKET_OPEN = 1;

/** Whether a request opens a WebSocket, as every link does. */
export function isUpgrade(request: Request): boolean {
  return (request.headers.get("upgrade") ?? "").toLowerCase() === "websocket";
}

/** The answer to a link request the object does not serve: a socket closed at once with the code that says why. */
function closedLink(code: number, reason: string): Response {
  const [client, server] = socketPair();
  server.accept();
  server.close(code, reason);
  return upgraded(client);
}

/** The answer to a link request for a project no object holds, on which the page shows the project list. */
export function missingProjectLink(): Response {
  return closedLink(LINK_CLOSE_CODES.missing, "This project no longer exists.");
}

/** The answer to a link request while the project's server is stopped, on which the page says so and offers to try again. */
export function stoppedLink(stop: ServerStop): Response {
  return closedLink(LINK_CLOSE_CODES.stopped, JSON.stringify(stop));
}

/**
 * Serve a page's link to `host` over a WebSocket. Each socket served is kept
 * in `sockets` while it is open, so the object can close them all, such as
 * when its project is deleted.
 */
export function serveLink(
  ctx: DurableObjectState,
  host: ProjectHost,
  request: Request,
  sockets: Set<HostedWebSocket>,
): Response {
  if (!isUpgrade(request)) {
    return new Response("The project link takes a WebSocket.", { status: 426 });
  }
  const [client, server] = socketPair();
  server.accept();
  if (new URL(request.url).searchParams.get("protocol") !== String(PROTOCOL_VERSION)) {
    server.close(LINK_CLOSE_CODES.outdated, "The page speaks another protocol version.");
    return upgraded(client);
  }
  sockets.add(server);
  const transport: LinkTransport = {
    send: (data) => {
      if (server.readyState !== SOCKET_OPEN) {
        // The page is gone; its close ends the link, and a link with no page has nothing left to say.
        return;
      }
      try {
        server.send(data);
      } catch (error) {
        // A page still there that misses a message no longer holds what the host holds,
        // so the link ends and the page connects again, rather than waiting on an answer.
        console.error("Could not send a message to the page.", error);
        try {
          server.close(INTERNAL_ERROR, "A message could not be sent.");
        } catch {
          // The socket closed as it failed.
        }
      }
    },
    close: (code, reason) => server.close(code, reason),
  };
  const served = serveHostLink(transport, host);
  server.addEventListener("message", (event) => served.message(String(event.data)));
  server.addEventListener("close", () => {
    sockets.delete(server);
    served.close();
    // The runtime answers the page's close by itself; the host only has to let the link go.
    // The page takes its last change with it. Each change is written as it ends, so this writes
    // only a write still waiting for the turn to end. A write that throws while it is asked for
    // must not escape the listener and reset the object, and one that fails is reported here.
    ctx.waitUntil(
      Promise.resolve()
        .then(() => host.session.flush())
        .catch((error: unknown) => console.error("Could not write the project as the page left.", error)),
    );
  });
  server.addEventListener("error", () => server.close(INTERNAL_ERROR, "The connection failed."));
  return upgraded(client);
}
