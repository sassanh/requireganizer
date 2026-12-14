import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { CfWorkerJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/cfworker";

import { type McpHostLink, type McpService, serveMcp } from "agents/mcp/server";
import { sessionlessRegistration } from "agents/registration";
import { linkInProcess } from "connection";
import { HostClient } from "project-client";
import type { ProjectHost } from "project-host";

/**
 * How many MCP sessions one object keeps. Each holds a coding agent's client
 * of the modules, not a replica of the project's store, so a session costs
 * little and the object keeps enough for several agents working at once and
 * the sessions their clients left without ending. When it holds as many as
 * it may, the session that went longest without a request makes room, so a
 * session left behind goes before one an agent is using. An evicted client is
 * told the session is not found and starts a new one, as the protocol asks;
 * a sessionless agent the spec owner let in goes on by its id there, without
 * being let in again.
 */
const MAX_SESSIONS = 16;

/** One coding agent's MCP session, with the server that answers it. */
interface HostedSession {
  readonly transport: WebStandardStreamableHTTPServerTransport;
  readonly service: McpService;
}

/** A JSON-RPC error, in the shape the MCP transport answers with. */
function jsonError(status: number, code: number, message: string): Response {
  return new Response(JSON.stringify({ jsonrpc: "2.0", error: { code, message }, id: null }), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/**
 * The project served over MCP inside its own Durable Object. The object holds
 * the only writable project, so a coding agent's tool call changes the same
 * project the page shows, and the page hears of the change through its own
 * link. Each session reaches the project through a client of it, as a server's
 * MCP process reaches the host it serves.
 */
export class HostedMcp {
  private readonly host: ProjectHost;
  private readonly version: string;
  /** The validator the SDK uses here: the Workers runtime forbids the code its own compiles. */
  private readonly validator = new CfWorkerJsonSchemaValidator();
  private readonly sessions = new Map<string, HostedSession>();

  constructor(host: ProjectHost, version: string) {
    this.host = host;
    this.version = version;
  }

  async handle(request: Request): Promise<Response> {
    try {
      const sessionId = request.headers.get("mcp-session-id");
      if (sessionId != null) return await this.continueSession(request, sessionId);
      return await this.startSession(request);
    } catch (error) {
      console.error(error);
      return jsonError(500, -32603, "The MCP server failed.");
    }
  }

  /** Answer a request in an existing session: a call, the event stream or the session's end. */
  private async continueSession(request: Request, sessionId: string): Promise<Response> {
    const session = this.sessions.get(sessionId);
    if (session == null) {
      // Take the body with the refusal, so the runtime is not left with a stream to read.
      await request.arrayBuffer();
      return jsonError(404, -32001, "Session not found");
    }
    // Moved to the end, which the map keeps last used: the first session is the one to make room.
    this.sessions.delete(sessionId);
    this.sessions.set(sessionId, session);
    return session.transport.handleRequest(request);
  }

  /** Answer the request that starts a session, which must be an initialization. */
  private async startSession(request: Request): Promise<Response> {
    if (request.method !== "POST") {
      await request.arrayBuffer();
      return jsonError(400, -32000, "An MCP session starts with an initialize request.");
    }
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return jsonError(400, -32700, "Parse error: Invalid JSON");
    }
    if (!isInitializeRequest(body)) {
      return jsonError(400, -32600, "Invalid Request: An MCP session starts with an initialize request.");
    }

    // A coding agent reaches the project's modules through the host itself: it
    // never shows the store, so no image of the project is copied for it.
    const client = new HostClient(() => linkInProcess(this.host, { store: false }));
    const pageUrl = new URL(request.url).origin + "/";
    const link: McpHostLink = {
      url: () => pageUrl,
      // This object serves the project itself; a session that ends leaves it serving.
      close: async () => {},
    };
    let service: McpService | null = null;
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: () => crypto.randomUUID(),
      onsessioninitialized: (sessionId) => {
        if (service != null) this.keep(sessionId, transport, service);
      },
      onsessionclosed: (sessionId) => this.forget(sessionId),
    });
    service = await serveMcp({
      link,
      client,
      version: this.version,
      transport,
      registration: sessionlessRegistration,
      jsonSchemaValidator: this.validator,
    });

    try {
      return await transport.handleRequest(request, { parsedBody: body });
    } finally {
      // A request the transport refused before initializing leaves no session to answer for it.
      if (transport.sessionId == null) await service.close();
    }
  }

  /** Keep a new session, making room when the object holds as many as it may. */
  private keep(sessionId: string, transport: WebStandardStreamableHTTPServerTransport, service: McpService): void {
    this.sessions.set(sessionId, { transport, service });
    while (this.sessions.size > MAX_SESSIONS) {
      const leastUsed = this.sessions.keys().next().value;
      if (leastUsed == null) return;
      this.forget(leastUsed);
    }
  }

  /** Let a session go, and its connection to the project with it. */
  private forget(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (session == null) return;
    this.sessions.delete(sessionId);
    void session.service.close();
  }
}
