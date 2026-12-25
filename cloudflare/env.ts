/** A binding to a class of Durable Objects, by the parts the Worker and the objects call. */
export interface ObjectNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): ObjectStub;
}

/** One Durable Object, reached by the requests it is sent. */
export interface ObjectStub {
  fetch(request: Request): Promise<Response>;
}

/** The bucket that keeps files, by the parts the Worker and the objects call. */
export interface FileBucket {
  get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null>;
  put(key: string, bytes: Uint8Array): Promise<unknown>;
  /** The files whose keys start with `prefix`, a part of them at a time. */
  list(options: { prefix: string; cursor?: string }): Promise<{ objects: readonly { key: string; uploaded: Date }[]; truncated: boolean; cursor?: string }>;
  delete(keys: string[]): Promise<void>;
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
  /** The files messages name, images and text files, of every project the deployment keeps. */
  FILES: FileBucket;
  /**
   * The bucket's S3 address, such as
   * `https://<account id>.r2.cloudflarestorage.com/<bucket>`, and a key that
   * may read it, to sign the links coding agents download files with. A
   * deployment without all three gives no links.
   */
  FILES_S3_URL?: string;
  FILES_ACCESS_KEY_ID?: string;
  FILES_SECRET_ACCESS_KEY?: string;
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
