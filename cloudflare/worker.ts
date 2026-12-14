import { accessIdentityOf, type AccessApplication } from "cloudflare/accessIdentity";
import { MCP_PATH } from "cloudflare/mcpPath";
import { LINK_PATH } from "connection";

/**
 * The bindings the deployment gives the Worker. The Workers types describe
 * these objects as their own runtime describes them, with `Request` and
 * `Response` of their own, which cannot be mixed with the ones the interface is
 * written in; the Worker names the parts it calls.
 */
export interface Env {
  /** The Durable Objects, one of which keeps each signed-in spec owner's project. */
  PROJECT: {
    idFromName(name: string): unknown;
    get(id: unknown): { fetch(request: Request): Promise<Response> };
  };
  /** The interface's files, from the server build. */
  ASSETS: { fetch(request: Request): Promise<Response> };
  /**
   * The Access team's domain, such as `myteam.cloudflareaccess.com`, whose
   * keys sign the identity Access puts on each request.
   */
  ACCESS_TEAM_DOMAIN?: string;
  /** The audience tag of the Access application in front of the Worker: an identity for any other application is refused. */
  ACCESS_AUD?: string;
  /**
   * Who the local development server is signed in as, since it stands outside
   * the hosting layer. A deployment leaves it unset and is opened only through
   * that layer's sign-in.
   */
  DEV_IDENTITY?: string;
}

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

/** The object that keeps one spec owner's project: the same for every page they open. */
async function objectNameOf(identity: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(identity));
  const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `spec:${hex}`;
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
 * The hosted project: the interface's files and the project's link, behind the
 * sign-in of the layer in front of the Worker, which authenticates every page
 * before it arrives. The Worker signs no one in; it checks the identity the
 * layer signed against the layer's keys and keeps that spec owner's project
 * apart from every other's, in an object of its own, so a request that reached
 * it some other way carries no identity it accepts.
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
    if (url.pathname === LINK_PATH || url.pathname === MCP_PATH) {
      // Another site's page never reaches the project, even carrying the sign-in.
      const origin = request.headers.get("origin");
      if (origin != null && origin !== url.origin) return refusedRequest();
      const project = env.PROJECT.get(env.PROJECT.idFromName(await objectNameOf(identity)));
      return project.fetch(request);
    }
    return env.ASSETS.fetch(request);
  },
};

export default hostedProject;

// The project's authority, which the deployment binds as PROJECT.
export { ProjectDurableObject } from "cloudflare/projectDurableObject";
