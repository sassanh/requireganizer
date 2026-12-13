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
   * Who the local development server is signed in as, since it stands outside
   * the hosting layer. A deployment leaves it unset and is opened only through
   * that layer's sign-in.
   */
  DEV_IDENTITY?: string;
}

/** The signed identity the hosting layer puts on every request it authenticated. */
const IDENTITY_HEADER = "Cf-Access-Jwt-Assertion";

const TEXT = { "content-type": "text/plain; charset=utf-8" };

/** The email in an identity assertion's claims; null when it carries none. */
function identityOf(assertion: string | null): string | null {
  const payload = assertion?.split(".")[1];
  if (payload == null) return null;
  const base64 = payload.replace(/-/g, "+").replace(/_/g, "/");
  try {
    const bytes = Uint8Array.from(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "=")), (character) =>
      character.charCodeAt(0),
    );
    const claims = JSON.parse(new TextDecoder().decode(bytes)) as { email?: unknown };
    if (typeof claims.email !== "string" || claims.email.length === 0) return null;
    // Email addresses name a person regardless of their capitals.
    return claims.email.toLowerCase();
  } catch {
    return null;
  }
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
 * before it arrives. The Worker never authenticates anyone; it reads who the
 * layer says the page belongs to and keeps that spec owner's project apart from
 * every other's, in an object of its own.
 *
 * A request the layer did not authenticate reaches no project and no interface.
 * The local development server has no such layer, so it stands in for it under
 * the identity it is given.
 */
const hostedProject = {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const identity = identityOf(request.headers.get(IDENTITY_HEADER)) ?? developmentIdentity(env);
    if (identity == null) return unauthorized();
    if (url.pathname === LINK_PATH || url.pathname === MCP_PATH) {
      // Another site's page never reaches the project, even carrying the sign-in.
      const origin = request.headers.get("origin");
      if (url.pathname === LINK_PATH && origin != null && origin !== url.origin) return refusedRequest();
      const project = env.PROJECT.get(env.PROJECT.idFromName(await objectNameOf(identity)));
      return project.fetch(request);
    }
    return env.ASSETS.fetch(request);
  },
};

export default hostedProject;

// The project's authority, which the deployment binds as PROJECT.
export { ProjectDurableObject } from "cloudflare/projectDurableObject";
