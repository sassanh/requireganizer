import type { DurableObjectState } from "@cloudflare/workers-types/index";

import { hostedSessions } from "agents/internal/hostedSessions";
import { hostedTemplates } from "agents/internal/hostedTemplates";
import { HostedMcp } from "cloudflare/hostedMcp";
import { MCP_PATH } from "cloudflare/mcpPath";
import { SettingsStore } from "cloudflare/settingsStore";
import { socketPair, upgraded } from "cloudflare/socketPair";
import { LINK_CLOSE_CODES, LINK_PATH, PROTOCOL_VERSION, serveHostLink, type LinkTransport } from "connection";
import { ProjectHost } from "project-host";
import { ProjectSession } from "project-session";
import { SqlPersistenceAdapter } from "storage/persistence/sqlAdapter";

import packageJson from "../package.json";

/** The close code for a connection that fails after the page reached the host. */
const INTERNAL_ERROR = 1011;

/** The ready state of a socket that is open, which the runtime gives only on its WebSocket class. */
const SOCKET_OPEN = 1;

/**
 * One project's authority in a Durable Object, which keeps it in the object's
 * own storage. The Worker passes this object the page's link and the coding
 * agents' MCP requests; the page then speaks the protocol it speaks to a
 * project server on a computer, so it runs the same way wherever its host is.
 * Each signed-in spec owner has an object of their own, holding one project.
 *
 * The object's storage, the spec owner's agent templates and the agent sessions
 * are read before the first request reaches the object. The project itself
 * opens from that storage as the session starts, so a page that arrives while
 * it opens sees it opening, never a store without a project. A page's socket
 * keeps the object alive, since the project host lives in memory; nothing
 * outlives the object but what its storage holds.
 */
export class ProjectDurableObject {
  /** The object's own state, which holds its storage and keeps its work alive after the answer. */
  private readonly ctx: DurableObjectState;
  /** The project's host, ready once its storage, the spec owner's templates and the agent sessions are read. */
  private readonly host: Promise<ProjectHost>;
  /** The project served to coding agents over MCP, made once the host is ready. */
  private hostedMcp: HostedMcp | null = null;

  constructor(ctx: DurableObjectState) {
    this.ctx = ctx;
    this.host = ctx.blockConcurrencyWhile(async () => {
      const persistence = new SqlPersistenceAdapter(ctx.storage);
      const settings = new SettingsStore(ctx.storage.sql);
      const session = new ProjectSession(persistence);
      const host = new ProjectHost(session, hostedTemplates(settings), hostedSessions(settings));
      session.start();
      return host;
    });
  }

  async fetch(request: Request): Promise<Response> {
    const host = await this.host;
    const url = new URL(request.url);
    if (url.pathname === MCP_PATH) {
      this.hostedMcp ??= new HostedMcp(host, packageJson.version);
      return this.hostedMcp.handle(request);
    }
    if (url.pathname !== LINK_PATH) return new Response("This object serves the project link and MCP only.", { status: 404 });
    if ((request.headers.get("upgrade") ?? "").toLowerCase() !== "websocket") {
      return new Response("The project link takes a WebSocket.", { status: 426 });
    }
    const [client, server] = socketPair();
    server.accept();
    if (url.searchParams.get("protocol") !== String(PROTOCOL_VERSION)) {
      server.close(LINK_CLOSE_CODES.outdated, "The page speaks another protocol version.");
      return upgraded(client);
    }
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
      served.close();
      // The runtime answers the page's close by itself; the host only has to let the link go.
      // The page takes its last change with it. Each change is written as it ends, so this writes
      // only a write still waiting for the turn to end. A write that throws while it is asked for
      // must not escape the listener and reset the object, and one that fails is reported here.
      this.ctx.waitUntil(
        Promise.resolve()
          .then(() => host.session.flush())
          .catch((error: unknown) => console.error("Could not write the project as the page left.", error)),
      );
    });
    server.addEventListener("error", () => server.close(INTERNAL_ERROR, "The connection failed."));
    return upgraded(client);
  }
}
