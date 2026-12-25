import { accessIdentityOf, type AccessApplication } from "cloudflare/accessIdentity";
import { bucketFiles } from "cloudflare/bucketFiles";
import type { Env } from "cloudflare/env";
import { ACCOUNT_HEADER, indexOf, INTERNAL, internalRequest, PROJECT_HEADER, projectObjectOf } from "cloudflare/internal";
import { projectOfMcpPath } from "cloudflare/mcpPath";
import { answerFileRequest, fileOfPath, LINK_PATH, LINK_PROJECT_PARAMETER } from "connection";

export type { Env } from "cloudflare/env";

/** The signed identity the hosting layer puts on every request it authenticated. */
const IDENTITY_HEADER = "Cf-Access-Jwt-Assertion";

const TEXT = { "content-type": "text/plain; charset=utf-8" };

/** The Access application the deployment names; null when it names none, as the local development server does not. */
function accessApplicationOf(env: Env): AccessApplication | null {
  const teamDomain = env.ACCESS_TEAM_DOMAIN?.trim() ?? "";
  const audience = env.ACCESS_AUD?.trim() ?? "";
  return teamDomain === "" || audience === "" ? null : { teamDomain, audience };
}

/**
 * The email of the person Access signed the request in as, once the
 * assertion it carries is checked against the application's keys and
 * audience; null without an application to check it against.
 */
async function signedInIdentity(request: Request, env: Env): Promise<string | null> {
  const assertion = request.headers.get(IDENTITY_HEADER);
  if (assertion == null) return null;
  const application = accessApplicationOf(env);
  if (application == null) {
    console.error(`A request carries ${IDENTITY_HEADER}, but ACCESS_TEAM_DOMAIN and ACCESS_AUD are not both set, so it cannot be checked.`);
    return null;
  }
  return accessIdentityOf(assertion, application);
}

/** The account of one spec owner, which names their index and their projects' objects: the same for every page they open. */
async function accountOf(identity: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(identity));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * The request as an object takes it: naming the account, and the project for
 * a project's object, in headers only the Worker sets, over any the request
 * came with.
 */
function forwarded(request: Request, account: string, projectId: string | null): Request {
  const headers = new Headers(request.headers);
  headers.set(ACCOUNT_HEADER, account);
  if (projectId == null) headers.delete(PROJECT_HEADER);
  else headers.set(PROJECT_HEADER, projectId);
  return new Request(request, { headers });
}

/**
 * Who the local development server stands in as, or null when no identity is
 * given. A deployment leaves `DEV_IDENTITY` unset: Access signs everyone in.
 */
function developmentIdentity(env: Env): string | null {
  return env.DEV_IDENTITY?.toLowerCase() ?? null;
}

/** The answer a request gets without a signed-in identity: no project data and no interface. */
function unauthorized(): Response {
  return new Response("This host opens only through its sign-in. Open its address in a browser and sign in.", {
    status: 401,
    headers: TEXT,
  });
}

/** The answer for another site's page: the browser carried the sign-in, the page is not this host's. */
function refusedRequest(): Response {
  return new Response("This host serves its own pages only.", { status: 403, headers: TEXT });
}

/**
 * The hosted project: the interface's files, the project's link and the files
 * its messages name, behind the sign-in of the layer in front of the Worker,
 * which authenticates every page before it arrives. The Worker signs no one
 * in; it checks the identity the layer signed against the layer's keys and
 * keeps that spec owner's project apart from every other's, in an object of
 * its own, so a request that reached it some other way carries no identity it
 * accepts.
 *
 * A request the layer did not authenticate reaches no project and no interface.
 * The local development server has no such layer, so it stands in for it under
 * the identity it is given.
 */
const hostedProject = {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const identity = (await signedInIdentity(request, env)) ?? developmentIdentity(env);
    if (identity == null) return unauthorized();
    const mcpProject = projectOfMcpPath(url.pathname);
    const file = fileOfPath(url.pathname);
    if (url.pathname === LINK_PATH || mcpProject != null || file != null) {
      // Another site's page never reaches a project, even carrying the sign-in.
      const origin = request.headers.get("origin");
      if (origin != null && origin !== url.origin) return refusedRequest();
      const account = await accountOf(identity);
      if (file != null) {
        // A file is kept only for a project that is there, since it goes with its project.
        if (request.method === "PUT") {
          const held = await projectObjectOf(env, account, file.projectId).fetch(internalRequest(INTERNAL.holds, account, { projectId: file.projectId }));
          if (!held.ok) return new Response("There is no such project.", { status: 404, headers: TEXT });
        }
        return answerFileRequest(bucketFiles(env.FILES, account), file, request);
      }
      // The projects overview links to the account's index; a project's page and its MCP address, to that project's object.
      const projectId = mcpProject ?? url.searchParams.get(LINK_PROJECT_PARAMETER);
      if (projectId == null || projectId === "") return indexOf(env, account).fetch(forwarded(request, account, null));
      return projectObjectOf(env, account, projectId).fetch(forwarded(request, account, projectId));
    }
    return env.ASSETS.fetch(request);
  },
};

export default hostedProject;

// Each project's authority, which the deployment binds as PROJECT, and each account's index of them, bound as INDEX.
export { ProjectDurableObject } from "cloudflare/projectDurableObject";
export { ProjectIndexDurableObject } from "cloudflare/projectIndexDurableObject";
