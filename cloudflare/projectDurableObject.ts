import type { DurableObjectState, WebSocket as HostedWebSocket } from "@cloudflare/workers-types/index";

import { hostedSessions } from "agents/internal/hostedSessions";
import { bucketFiles } from "cloudflare/bucketFiles";
import type { Env } from "cloudflare/env";
import { HostedMcp } from "cloudflare/hostedMcp";
import type { CreateRequest, ProjectTouch } from "cloudflare/indexPersistence";
import { type IndexTemplates, indexTemplates, type TemplateChanges } from "cloudflare/indexTemplates";
import {
  ACCOUNT_HEADER,
  INTERNAL,
  indexOf,
  internalErrorResponse,
  internalRequest,
  PROJECT_HEADER,
} from "cloudflare/internal";
import { MCP_PATH_PREFIX, projectOfMcpPath } from "cloudflare/mcpPath";
import { isUpgrade, missingProjectLink, serveLink, stoppedLink } from "cloudflare/servedLink";
import { SettingsStore } from "cloudflare/settingsStore";
import { countStart } from "cloudflare/startGuard";
import { StoppedMcp } from "cloudflare/stoppedMcp";
import { LINK_CLOSE_CODES, LINK_PATH, LINK_TRY_AGAIN_PARAMETER, type ServerStop } from "connection";
import { getUserFacingErrorMessage } from "lib/errors";
import { ProjectHost } from "project-host";
import { ProjectSession } from "project-session";
import { PieceStore } from "storage";
import type { PersistenceAdapter } from "storage/persistence/adapter";
import { SqlPersistenceAdapter } from "storage/persistence/sqlAdapter";

import packageJson from "../package.json";

/** How long after a change the object waits before telling the index the project's name and time, so a burst of changes tells it once. */
const TOUCH_DELAY_MS = 2000;

/** The project's host and what serves it, once the object has read its storage. */
interface Served {
  readonly account: string;
  readonly projectId: string;
  readonly persistence: SqlPersistenceAdapter;
  readonly settings: SettingsStore;
  readonly host: ProjectHost;
  readonly templates: IndexTemplates;
  hostedMcp: HostedMcp | null;
}

/**
 * One project's authority in a Durable Object, which keeps it in the
 * object's own storage. The Worker passes this object the page's link and the
 * coding agents' MCP requests for its project; the page then speaks the
 * protocol it speaks to a project server on a computer, so it runs the same
 * way wherever its host is. Each project of each signed-in spec owner has an
 * object of its own; the account's index creates, renames and deletes it
 * here, and keeps the agent templates every project of the account shares.
 *
 * The object starts serving with the first request that names its project:
 * it reads its storage, the agent sessions and the account's templates, and
 * the project opens from that storage as a page or coding agent asks. A
 * page's socket keeps the object alive, since the project host lives in
 * memory; nothing outlives the object but what its storage holds, the coding
 * agents' MCP sessions among it. An object that starts again and again, as
 * one that crashes does, stops opening the project until the spec owner asks
 * it to try again.
 */
export class ProjectDurableObject {
  private readonly ctx: DurableObjectState;
  private readonly env: Env;
  private served: Promise<Served> | null = null;
  /** Whether this start of the object may open the project: null when it may, else the stop. Asked once, before the first page or coding agent is served. */
  private start: Promise<ServerStop | null> | null = null;
  /** What answers the coding agents while the object is stopped. */
  private stoppedMcp: StoppedMcp | null = null;
  private readonly sockets = new Set<HostedWebSocket>();
  private touchTimer: ReturnType<typeof setTimeout> | null = null;
  /** The template changes sent to the index, each after the one before. */
  private templateSends: Promise<void> = Promise.resolve();
  /** How many template changes are sent and not yet answered. */
  private templateSendsOpen = 0;

  constructor(ctx: DurableObjectState, env: Env) {
    this.ctx = ctx;
    this.env = env;
  }

  /** Whether the object's storage holds the project, read without writing anything, so an unknown project leaves no storage behind. */
  private holds(projectId: string): boolean {
    const sql = this.ctx.storage.sql;
    if (sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'project'").toArray().length === 0) return false;
    return sql.exec("SELECT id FROM project WHERE id = ?", projectId).toArray().length > 0;
  }

  /** Read the account's templates from its index. */
  private async indexTemplatesOf(account: string): Promise<unknown> {
    const response = await indexOf(this.env, account).fetch(internalRequest(INTERNAL.templates, account));
    if (!response.ok) throw new Error(`The index answered ${response.status} for the templates.`);
    return response.json();
  }

  /**
   * Send the account's index what a save of the templates changed, after it
   * shows here, each save after the one before. Once the last one sent is
   * answered, show the list the index holds, with what other projects saved.
   */
  private sendTemplateChanges(account: string, changes: TemplateChanges, show: (held: unknown) => void): void {
    this.templateSendsOpen += 1;
    const sent = this.templateSends
      .then(async () => {
        const response = await indexOf(this.env, account).fetch(internalRequest(INTERNAL.templates, account, { body: changes }));
        if (!response.ok) {
          await response.arrayBuffer();
          throw new Error(`The index answered ${response.status}.`);
        }
        const held = (await response.json()) as unknown;
        if (this.templateSendsOpen === 1) show(held);
      })
      .catch((error: unknown) => console.error("Could not save the agent templates to the index.", error))
      .finally(() => {
        this.templateSendsOpen -= 1;
      });
    this.templateSends = sent;
    this.ctx.waitUntil(sent);
  }

  /** Tell the index the project's name and time, a moment after it changed. */
  private touch(served: Pick<Served, "account" | "persistence">): void {
    if (this.touchTimer != null) return;
    this.touchTimer = setTimeout(() => {
      this.touchTimer = null;
      this.ctx.waitUntil(
        served.persistence.projects
          .list()
          .then(async ([project]) => {
            if (project == null) return;
            const touch: ProjectTouch = project;
            const response = await indexOf(this.env, served.account).fetch(
              internalRequest(INTERNAL.touch, served.account, { body: touch }),
            );
            await response.arrayBuffer();
          })
          .catch((error: unknown) => console.error("Could not tell the index of the project's change.", error)),
      );
    }, TOUCH_DELAY_MS);
  }

  /** The project's host, made with the first request that names the project. */
  private serve(account: string, projectId: string): Promise<Served> {
    this.served ??= this.ctx.blockConcurrencyWhile(async () => {
      const persistence = new SqlPersistenceAdapter(this.ctx.storage, { files: bucketFiles(this.env, account) });
      const settings = new SettingsStore(this.ctx.storage.sql);
      let held: unknown = [];
      try {
        held = await this.indexTemplatesOf(account);
      } catch (error) {
        console.error("Could not read the agent templates from the index.", error);
      }
      const templates: IndexTemplates = indexTemplates(held, (changes) =>
        this.sendTemplateChanges(account, changes, (list) => templates.refresh(list)),
      );
      // A change of the project's name or content is told to the index, which lists the project by them.
      const touching: PersistenceAdapter = {
        traits: persistence.traits,
        record: persistence.record,
        files: persistence.files,
        outsideChanges: persistence.outsideChanges,
        projects: {
          ...persistence.projects,
          write: async (write) => {
            await persistence.projects.write(write);
            this.touch({ account, persistence });
          },
          rename: async (id, name) => {
            await persistence.projects.rename(id, name);
            this.touch({ account, persistence });
          },
        },
      };
      const session = new ProjectSession(touching);
      // The agent sessions stay with the project: a coding agent's session is kept where its project is.
      const host = new ProjectHost(session, templates, hostedSessions(settings), {
        projectLinks: { mcpPath: MCP_PATH_PREFIX },
      });
      session.start();
      return { account, projectId, persistence, settings, host, templates, hostedMcp: null };
    });
    return this.served;
  }

  /** Count this start of the object, kept in its storage before anything else is done, so that a crash that follows leaves it counted. */
  private counted(tryAgain: boolean): Promise<ServerStop | null> {
    return this.ctx.blockConcurrencyWhile(async () => {
      const stop = countStart(new SettingsStore(this.ctx.storage.sql), { tryAgain });
      await this.ctx.storage.sync();
      return stop;
    });
  }

  /** Why the object may not open the project; null when it may, as once the spec owner has it `tryAgain`. */
  private async stopped(options: { tryAgain: boolean }): Promise<ServerStop | null> {
    const start = (this.start ??= this.counted(false));
    const stop = await start;
    if (stop == null || !options.tryAgain) return stop;
    // Two pages may ask at once; the first is enough.
    if (this.start === start) {
      this.start = this.counted(true);
      await this.start;
      this.stoppedMcp?.release();
      this.stoppedMcp = null;
    }
    return this.start;
  }

  async fetch(request: Request): Promise<Response> {
    const account = request.headers.get(ACCOUNT_HEADER);
    const projectId = request.headers.get(PROJECT_HEADER);
    if (account == null || account === "" || projectId == null || projectId === "") {
      return new Response("The request names no account or project.", { status: 400 });
    }
    const url = new URL(request.url);
    if (url.pathname === INTERNAL.create) return this.create(account, projectId, request);

    const missing = this.served == null && !this.holds(projectId);
    if (url.pathname === INTERNAL.holds) return new Response(null, { status: missing ? 404 : 204 });
    if (url.pathname === LINK_PATH) {
      if (missing) return missingProjectLink();
      const stop = await this.stopped({ tryAgain: isUpgrade(request) && url.searchParams.has(LINK_TRY_AGAIN_PARAMETER) });
      if (stop != null) return stoppedLink(stop);
      const served = await this.serve(account, projectId);
      // Another project's page may have changed the templates since this one last read them.
      this.ctx.waitUntil(
        this.indexTemplatesOf(account)
          // A change sent from here and not yet answered would not show in what the index holds.
          .then((held) => {
            if (this.templateSendsOpen === 0) served.templates.refresh(held);
          })
          .catch((error: unknown) => console.error("Could not read the agent templates from the index.", error)),
      );
      return serveLink(this.ctx, served.host, request, this.sockets);
    }
    if (projectOfMcpPath(url.pathname) === projectId) {
      if (missing) {
        await request.arrayBuffer();
        return new Response(JSON.stringify({ jsonrpc: "2.0", error: { code: -32001, message: "No such project." }, id: null }), {
          status: 404,
          headers: { "content-type": "application/json" },
        });
      }
      const stop = await this.stopped({ tryAgain: false });
      if (stop != null) {
        this.stoppedMcp ??= new StoppedMcp(stop, projectId, packageJson.version);
        return this.stoppedMcp.handle(request);
      }
      const served = await this.serve(account, projectId);
      served.hostedMcp ??= new HostedMcp(served.host, packageJson.version, served.settings);
      return served.hostedMcp.handle(request);
    }
    if (url.pathname === INTERNAL.rename || url.pathname === INTERNAL.delete) {
      if (missing) return internalErrorResponse(404, { name: "ProjectStorageError", message: "That project no longer exists." });
      const served = await this.serve(account, projectId);
      return url.pathname === INTERNAL.rename ? this.rename(served, request) : this.delete(served, request);
    }
    return new Response("This object serves its project's link and MCP only.", { status: 404 });
  }

  /** Keep the new project the index hands this object, which holds none yet. */
  private async create(account: string, projectId: string, request: Request): Promise<Response> {
    const created = (await request.json()) as CreateRequest;
    if (created.project.id !== projectId) {
      return internalErrorResponse(400, { name: "ProjectStorageError", message: "The project is not the one this object keeps." });
    }
    if (this.holds(projectId)) {
      return internalErrorResponse(409, { name: "ProjectStorageError", message: "A project with this id already exists." });
    }
    try {
      const { persistence } = await this.serve(account, projectId);
      const bytes = new Map(created.pieces.map(([address, piece]) => [address, piece] as const));
      const pieces = new PieceStore((address) => bytes.get(address) ?? null);
      pieces.adoptStored(created.address);
      await persistence.projects.create({ ...created, state: pieces.stateAt(created.address) });
      return new Response(null, { status: 204 });
    } catch (error) {
      console.error("Could not create the project.", error);
      return internalErrorResponse(500, { name: "ProjectStorageError", message: getUserFacingErrorMessage(error, "Could not save the project.") });
    }
  }

  private async rename(served: Served, request: Request): Promise<Response> {
    const { name } = (await request.json()) as { name: unknown };
    if (typeof name !== "string") return internalErrorResponse(400, { name: "UserFacingError", message: "Name the project." });
    try {
      await served.host.session.renameListedProject(served.projectId, name);
      return new Response(null, { status: 204 });
    } catch (error) {
      return internalErrorResponse(400, {
        name: error instanceof Error ? error.name : "Error",
        message: getUserFacingErrorMessage(error, "Could not rename the project."),
      });
    }
  }

  /**
   * Delete the project, closing it first for every page and coding agent
   * when asked to; then let the object's storage go, and send each page still
   * linked here back to the project list.
   */
  private async delete(served: Served, request: Request): Promise<Response> {
    const { closeOpen } = (await request.json()) as { closeOpen: unknown };
    try {
      await served.host.session.deleteProject(served.projectId, { closeOpen: closeOpen === true });
    } catch (error) {
      const name = error instanceof Error ? error.name : "Error";
      return internalErrorResponse(name === "ProjectOpenError" ? 409 : 500, {
        name,
        message: getUserFacingErrorMessage(error, "Could not delete the project."),
      });
    }
    if (this.touchTimer != null) clearTimeout(this.touchTimer);
    this.touchTimer = null;
    this.served = null;
    this.start = null;
    served.host.session.dispose();
    await this.ctx.storage.deleteAll();
    for (const socket of this.sockets) {
      try {
        socket.close(LINK_CLOSE_CODES.missing, "This project no longer exists.");
      } catch {
        // The socket closed already.
      }
    }
    this.sockets.clear();
    return new Response(null, { status: 204 });
  }
}
