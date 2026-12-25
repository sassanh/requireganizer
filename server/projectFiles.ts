import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";

import { answerFileRequest, fileOfPath } from "connection";
import { cookieValue } from "lib/cookies";
import type { FilePersistence } from "storage/persistence";

import { tokenCookieName } from "./projectSocket";
import { ownHosts, requestTarget } from "./requestTarget";

/**
 * Take a page's request for a project's file, or to keep one; false when the
 * request is for something else. As the project link does, it serves only
 * pages of this server: the request must carry the token cookie its pages
 * received, and come from no other origin.
 */
export function serveFile(
  request: IncomingMessage,
  response: ServerResponse,
  options: { files: FilePersistence; port: number; token: string },
): boolean {
  const url = requestTarget(request);
  const place = url == null ? null : fileOfPath(url.pathname);
  if (url == null || place == null) return false;
  const { origin } = request.headers;
  const own = origin == null || [...ownHosts(options.port)].some((host) => origin === `http://${host}`);
  if (!own || cookieValue(request.headers.cookie, tokenCookieName(options.port)) !== options.token) {
    response.writeHead(403).end();
    return true;
  }
  void answered().catch((error: unknown) => {
    console.error("A file could not be served.", error);
    if (!response.headersSent) response.writeHead(500);
    response.end();
  });
  return true;

  async function answered(): Promise<void> {
    const method = request.method ?? "GET";
    const length = request.headers["content-length"];
    const asked = new Request(url!, {
      method,
      headers: length == null ? {} : { "content-length": length },
      ...(method === "PUT" ? { body: Readable.toWeb(request) as ReadableStream<Uint8Array>, duplex: "half" } : {}),
    });
    const answer = await answerFileRequest(options.files, place!, asked);
    response.writeHead(answer.status, Object.fromEntries(answer.headers));
    response.end(new Uint8Array(await answer.arrayBuffer()));
  }
}
