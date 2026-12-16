import type { DurableObjectState, WebSocket as HostedWebSocket } from "@cloudflare/workers-types/index";

import { hostedTemplates } from "agents/internal/hostedTemplates";
import { memorySessions } from "agents/sessions";
import type { TemplatesSource } from "agents/templates";
import type { Env } from "cloudflare/env";
import { IndexPersistence, type ProjectTouch } from "cloudflare/indexPersistence";
import { parseTemplateChanges, withTemplateChanges } from "cloudflare/indexTemplates";
import { ACCOUNT_HEADER, INTERNAL, projectObjectOf } from "cloudflare/internal";
import { MCP_PATH_PREFIX } from "cloudflare/mcpPath";
import { serveLink } from "cloudflare/servedLink";
import { SettingsStore } from "cloudflare/settingsStore";
import { LINK_PATH } from "connection";
import { ProjectHost } from "project-host";
import { ProjectSession } from "project-session";

const JSON_HEADERS = { "content-type": "application/json" };

/** Whether a value is a project's name and time, as its object tells them. */
function isTouch(value: unknown): value is ProjectTouch {
  if (typeof value !== "object" || value == null) return false;
  const { id, name, updatedAt } = value as Record<string, unknown>;
  return typeof id === "string" && typeof name === "string" && typeof updatedAt === "string";
}

/**
 * One signed-in spec owner's index, in a Durable Object of its own: the list
 * of their projects, and what every project of theirs shares, the agent
 * templates with the providers' keys. The projects overview links here; a
 * page that opens a project links to that project's own object, which the
 * index creates, renames and deletes it through.
 */
export class ProjectIndexDurableObject {
  private readonly ctx: DurableObjectState;
  private readonly env: Env;
  /** The account this index serves, which the Worker names on every request. */
  private account = "";
  private readonly persistence: IndexPersistence;
  private readonly templates: TemplatesSource;
  private readonly host: ProjectHost;
  private readonly sockets = new Set<HostedWebSocket>();

  constructor(ctx: DurableObjectState, env: Env) {
    this.ctx = ctx;
    this.env = env;
    const settings = new SettingsStore(ctx.storage.sql);
    this.templates = hostedTemplates(settings);
    this.persistence = new IndexPersistence(ctx.storage.sql, {
      account: () => this.account,
      projectObject: (projectId) => projectObjectOf(this.env, this.account, projectId),
    });
    const session = new ProjectSession(this.persistence);
    // The index opens no project, so it keeps no coding agent's session.
    this.host = new ProjectHost(session, this.templates, memorySessions(), { projectLinks: { mcpPath: MCP_PATH_PREFIX } });
    session.start();
  }

  async fetch(request: Request): Promise<Response> {
    const account = request.headers.get(ACCOUNT_HEADER);
    if (account == null || account === "") return new Response("The request names no account.", { status: 400 });
    this.account = account;
    const url = new URL(request.url);
    switch (url.pathname) {
      case LINK_PATH:
        return serveLink(this.ctx, this.host, request, this.sockets);
      case INTERNAL.templates:
        if (request.method === "POST") {
          // A project's object sends what one save changed, so what other projects saved since it read the list stays.
          const changes = parseTemplateChanges(await request.json());
          if (changes == null) return new Response("Template changes name templates to put and ids to remove.", { status: 400 });
          this.templates.save(withTemplateChanges(this.templates.read(), changes));
        }
        return new Response(JSON.stringify(this.templates.read()), { headers: JSON_HEADERS });
      case INTERNAL.touch: {
        const touch = (await request.json()) as unknown;
        if (!isTouch(touch)) return new Response("A touch names a project, its name and its time.", { status: 400 });
        this.persistence.touch(touch);
        return new Response(null, { status: 204 });
      }
      default:
        return new Response("The index serves the projects overview's link only.", { status: 404 });
    }
  }
}
