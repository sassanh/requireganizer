// The low-level server, as the project's own: the tool it lists is no fixed part of this program.
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { CfWorkerJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/cfworker";

import { type ServerStop, stopText } from "connection";
import { projectHref } from "lib/routes";

/**
 * What answers coding agents while the project's server is stopped, without
 * opening the project: every call, in whatever session, is told of the stop
 * and to tell the agent's user. A client's event stream is held open, so it
 * does not connect again and again, until `release` ends it as the spec
 * owner tries again; the client then opens it anew and resumes its session.
 */
export class StoppedMcp {
  private readonly text: (origin: string) => string;
  private readonly version: string;
  private readonly validator = new CfWorkerJsonSchemaValidator();
  private readonly streams = new Set<ReadableStreamDefaultController<Uint8Array>>();

  constructor(stop: ServerStop, projectId: string, version: string) {
    this.version = version;
    this.text = (origin) =>
      `${stopText(stop)} Tell your user this now, and that they can open it again with “Try again” at ${origin}${projectHref(projectId)}. Call no Requireganizer tool until they say it is open again.`;
  }

  async handle(request: Request): Promise<Response> {
    if (request.method === "GET") return this.heldStream();
    if (request.method === "DELETE") return new Response(null, { status: 200 });
    const text = this.text(new URL(request.url).origin);
    const server = new Server(
      { name: "requireganizer", version: this.version },
      { capabilities: { tools: { listChanged: true }, experimental: { "claude/channel": {} } }, instructions: text, jsonSchemaValidator: this.validator },
    );
    server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: [{ name: "get_workflow_state", description: text, inputSchema: { type: "object" as const } }] }));
    server.setRequestHandler(CallToolRequestSchema, () => ({ content: [{ type: "text" as const, text }], isError: true }));
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await server.connect(transport);
    const answer = await transport.handleRequest(request);
    if (request.headers.has("mcp-session-id")) return answer;
    // A session started now is one the project's own server does not know, and the client starts another once told so.
    const headers = new Headers(answer.headers);
    headers.set("mcp-session-id", crypto.randomUUID());
    return new Response(answer.body, { status: answer.status, headers });
  }

  private heldStream(): Response {
    let held: ReadableStreamDefaultController<Uint8Array> | null = null;
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => {
        held = controller;
        this.streams.add(controller);
        controller.enqueue(new TextEncoder().encode(": stopped\n\n"));
      },
      cancel: () => {
        if (held != null) this.streams.delete(held);
      },
    });
    return new Response(body, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache, no-transform" } });
  }

  release(): void {
    for (const stream of this.streams) stream.close();
    this.streams.clear();
  }
}
