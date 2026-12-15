/** A binding to a class of Durable Objects, by the parts the Worker and the objects call. */
export interface ObjectNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): ObjectStub;
}

/** One Durable Object, reached by the requests it is sent. */
export interface ObjectStub {
  fetch(request: Request): Promise<Response>;
}

/**
 * The bindings the deployment gives the Worker and its objects. The Workers
 * types describe these objects as their own runtime describes them, with
 * `Request` and `Response` of their own, which cannot be mixed with the ones
 * the interface is written in; the Worker names the parts it calls.
 */
export interface Env {
  /** The Durable Objects that each keep one project of one signed-in spec owner. */
  PROJECT: ObjectNamespace;
  /** The Durable Objects that each keep one signed-in spec owner's list of projects, agent templates and providers' keys. */
  INDEX: ObjectNamespace;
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
