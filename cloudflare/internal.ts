import type { Env, ObjectStub } from "cloudflare/env";

/**
 * The paths the Worker and the objects send each other's objects, under a
 * prefix the Worker never forwards from outside: a page or a coding agent
 * reaches only the link and the MCP addresses.
 */
export const INTERNAL = {
  /** The index's agent templates, as JSON: read with GET, changed with a POST of what one save changed, which answers the list. */
  templates: "/internal/templates",
  /** A project's name and time, which its object tells the index after a change. */
  touch: "/internal/touch",
  /** A new project, which the index hands the object that is to keep it. */
  create: "/internal/create",
  /** Give a project another name, in the object that keeps it. */
  rename: "/internal/rename",
  /** Delete a project, in the object that keeps it. */
  delete: "/internal/delete",
  /** Whether the object keeps the project: 204, else 404. */
  holds: "/internal/holds",
} as const;

/** The signed-in spec owner, as a hash of their identity, which the Worker puts on every request it passes an object. */
export const ACCOUNT_HEADER = "x-requireganizer-account";
/** The project a request to a project's object is for, which the Worker puts on every request it passes that object. */
export const PROJECT_HEADER = "x-requireganizer-project";

/** The origin of requests between objects, which no page has. */
const INTERNAL_ORIGIN = "https://requireganizer.internal";

/** The index that keeps the account's projects. */
export function indexOf(env: Env, account: string): ObjectStub {
  return env.INDEX.get(env.INDEX.idFromName(`index:${account}`));
}

/** The object that keeps one of the account's projects. */
export function projectObjectOf(env: Env, account: string, projectId: string): ObjectStub {
  return env.PROJECT.get(env.PROJECT.idFromName(`project:${account}:${projectId}`));
}

/** A request between objects, naming the account and, for a project's object, the project. */
export function internalRequest(
  path: string,
  account: string,
  options: { projectId?: string; method?: string; body?: unknown } = {},
): Request {
  const headers = new Headers({ [ACCOUNT_HEADER]: account });
  if (options.projectId != null) headers.set(PROJECT_HEADER, options.projectId);
  if (options.body !== undefined) headers.set("content-type", "application/json");
  return new Request(new URL(path, INTERNAL_ORIGIN), {
    method: options.method ?? (options.body === undefined ? "GET" : "POST"),
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
}

/** An error an object answers another with: its name and message, so the caller throws it again. */
export interface InternalError {
  name: string;
  message: string;
}

export function internalErrorResponse(status: number, error: InternalError): Response {
  return new Response(JSON.stringify(error), { status, headers: { "content-type": "application/json" } });
}

/** The error a refused internal request carries; null when it carries none it can read. */
export async function internalErrorOf(response: Response): Promise<InternalError | null> {
  try {
    const body = (await response.json()) as unknown;
    if (typeof body !== "object" || body == null) return null;
    const { name, message } = body as Record<string, unknown>;
    return typeof name === "string" && typeof message === "string" ? { name, message } : null;
  } catch {
    return null;
  }
}
