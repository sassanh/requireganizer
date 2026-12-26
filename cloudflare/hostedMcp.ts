import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { type InitializeRequest, isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { CfWorkerJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/cfworker";

import type { AgentId, KeptAgents } from "agents";
import { type McpHostLink, type McpService, serveMcp } from "agents/mcp/server";
import { sessionlessRegistration } from "agents/registration";
import { linkInProcess } from "connection";
import { isRecord } from "lib/json";
import { HostClient } from "project-client";
import type { ProjectHost } from "project-host";
import { type HostedJson, hostedJson, type HostedJsonStore } from "storage/persistence/hostedJson";

/**
 * How many MCP sessions one object keeps, running or not. Each running one
 * holds a coding agent's client of the modules, not a replica of the
 * project's store, so a session costs little and the object keeps enough for
 * several agents working at once and the sessions their clients left without
 * ending. When it holds as many as it may, the session that went longest
 * without a request makes room, so a session left behind goes before one an
 * agent is using. An evicted client is told the session is not found and
 * starts a new one, as the protocol asks; a sessionless agent the spec owner
 * let in goes on by its id there, without being let in again.
 */
const MAX_SESSIONS = 16;

const SESSIONS_KEY = "mcp sessions";

/** What the object's storage keeps of a coding agent's MCP session, so that it can resume once the object started anew. */
interface StoredSession {
  readonly id: string;
  /** The request its client started it with, which tells what the client is. */
  readonly initialize: InitializeRequest;
  /** The sessionless agents its connection to the project serves, as the project's agents say. */
  agents: readonly AgentId[];
}

/** The server that answers a session's requests, with its connection to the project. */
interface RunningSession {
  readonly transport: WebStandardStreamableHTTPServerTransport;
  readonly service: McpService;
}

/** A session the object keeps. */
interface HostedSession extends StoredSession {
  /** Its server, once started; null for one from before the object started anew that did not resume. */
  running: Promise<RunningSession> | null;
}

/** The sessions the storage held, longest without a write first; an entry that cannot be read is left out. */
function readStored(value: unknown): HostedSession[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry: unknown): HostedSession[] => {
    if (!isRecord(entry) || typeof entry.id !== "string" || !isInitializeRequest(entry.initialize) || !Array.isArray(entry.agents)) return [];
    return [{ id: entry.id, initialize: entry.initialize, agents: entry.agents.filter((id) => typeof id === "string"), running: null }];
  });
}

/** A JSON-RPC error, in the shape the MCP transport answers with. */
function jsonError(status: number, code: number, message: string): Response {
  return new Response(JSON.stringify({ jsonrpc: "2.0", error: { code, message }, id: null }), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** A message the object sends a session's server in its client's place, whose content goes beside it. */
function postInPlaceOfClient(url: string, headers: Record<string, string> = {}): Request {
  return new Request(url, { method: "POST", headers: { accept: "application/json, text/event-stream", "content-type": "application/json", ...headers } });
}

/**
 * The project served over MCP inside its own Durable Object. The object holds
 * the only writable project, so a coding agent's tool call changes the same
 * project the page shows, and the page hears of the change through its own
 * link. Each session reaches the project through a client of it, as a server's
 * MCP process reaches the host it serves.
 *
 * The object starts anew whenever the app is deployed, which ends every
 * session's server and event stream. Its storage keeps the sessions, so a
 * client that opens its event stream again goes on in its session, and its
 * agents hear the project again.
 */
export class HostedMcp {
  private readonly host: ProjectHost;
  private readonly version: string;
  /** The validator the SDK uses here: the Workers runtime forbids the code its own compiles. */
  private readonly validator = new CfWorkerJsonSchemaValidator();
  private readonly stored: HostedJson;
  /** The sessions by id, longest without a request first. */
  private readonly sessions: Map<string, HostedSession>;

  constructor(host: ProjectHost, version: string, storage: HostedJsonStore) {
    this.host = host;
    this.version = version;
    this.stored = hostedJson(storage, SESSIONS_KEY);
    this.sessions = new Map(readStored(this.stored.held).map((session) => [session.id, session]));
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

  /**
   * Answer a request in an existing session: a call, the event stream or the
   * session's end. A session that has not resumed since the object started
   * anew resumes only as its client opens the event stream. A call in it is
   * told the session is not found: a client that gave up on its stream opens
   * another only with the new session it starts on that answer, and would
   * hear nothing from the project in the old one.
   */
  private async continueSession(request: Request, sessionId: string): Promise<Response> {
    const session = this.sessions.get(sessionId);
    if (session == null || (session.running == null && request.method !== "GET" && request.method !== "DELETE")) {
      // Take the body with the refusal, so the runtime is not left with a stream to read.
      await request.arrayBuffer();
      return jsonError(404, -32001, "Session not found");
    }
    // Moved to the end, which the map keeps last used: the first session is the one to make room.
    this.sessions.delete(sessionId);
    this.sessions.set(sessionId, session);
    if (session.running != null) return (await session.running).transport.handleRequest(request);
    if (request.method === "GET") return this.resumeSession(request, session);
    this.forget(sessionId);
    return new Response(null, { status: 200 });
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
    const session: HostedSession = { id: crypto.randomUUID(), initialize: body, agents: [], running: null };
    const { running, answer } = await this.run(session, request);
    if (running != null) {
      session.running = Promise.resolve(running);
      this.keep(session);
    }
    return answer;
  }

  /**
   * Resume a session as its client opens the event stream again. The session
   * is running from here on for every other request, so none starts a second
   * server for it; a client refused its stream has not resumed it.
   */
  private async resumeSession(request: Request, session: HostedSession): Promise<Response> {
    session.running = this.runAgain(session, request.url);
    let resumed = false;
    try {
      const { transport } = await session.running;
      const answer = await transport.handleRequest(request);
      resumed = answer.ok;
      return answer;
    } finally {
      if (!resumed) this.stop(session);
    }
  }

  /** Start the server of a session from before the object started anew, telling it what its client told the one before. */
  private async runAgain(session: HostedSession, url: string): Promise<RunningSession> {
    // The project's agents are known only once it is open, and those the session serves are taken from them.
    await this.host.session.openOnlyProject();
    if (this.host.session.keptBesideId() == null) throw new Error("An MCP session cannot resume: the project did not open.");
    const { running, answer } = await this.run(session, postInPlaceOfClient(url));
    // The client has the answer from when it started the session; the server is ready once it gave it.
    const answered = await answer.text();
    if (running == null) throw new Error(`An MCP session cannot resume: ${answered}`);
    await running.transport.handleRequest(postInPlaceOfClient(url, { "mcp-session-id": session.id }), {
      parsedBody: { jsonrpc: "2.0", method: "notifications/initialized" },
    });
    return running;
  }

  /**
   * Start a session's server with the request its client started the session
   * with, which `request` carries: its answer, and the server, or null when
   * it refused the request.
   */
  private async run(session: HostedSession, request: Request): Promise<{ running: RunningSession | null; answer: Response }> {
    const keptAgents: KeptAgents = {
      get ids() {
        return session.agents;
      },
      keep: (ids) => {
        session.agents = ids;
        this.store();
      },
    };
    // A coding agent reaches the project's modules through the host itself: it
    // never shows the store, so no image of the project is copied for it.
    const client = new HostClient(() => linkInProcess(this.host, { store: false, keptAgents }));
    const pageUrl = new URL(request.url).origin + "/";
    const link: McpHostLink = {
      url: () => pageUrl,
      // This object serves the project itself; a session that ends leaves it serving.
      close: async () => {},
    };
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: () => session.id,
      onsessionclosed: (sessionId) => this.forget(sessionId),
    });
    const service = await serveMcp({
      link,
      client,
      version: this.version,
      transport,
      registration: sessionlessRegistration,
      jsonSchemaValidator: this.validator,
    });

    try {
      const answer = await transport.handleRequest(request, { parsedBody: session.initialize });
      return { running: transport.sessionId == null ? null : { transport, service }, answer };
    } finally {
      // A request the transport refused before initializing leaves no session to answer for it.
      if (transport.sessionId == null) await service.close();
    }
  }

  /** Keep a new session, making room when the object holds as many as it may. */
  private keep(session: HostedSession): void {
    this.sessions.set(session.id, session);
    this.store();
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
    this.stop(session);
    this.store();
  }

  /** Stop a session's server and its connection to the project, once it started. */
  private stop(session: HostedSession): void {
    const { running } = session;
    session.running = null;
    // One that failed to start left nothing to stop, and whoever started it hears why.
    running?.then(({ service }) => service.close()).catch(() => {});
  }

  /** Keep the sessions in the object's storage. One it cannot keep goes on until the object starts anew. */
  private store(): void {
    try {
      this.stored.write([...this.sessions.values()].map(({ id, initialize, agents }): StoredSession => ({ id, initialize, agents })));
    } catch (error) {
      console.error("Could not keep the MCP sessions.", error);
    }
  }
}
