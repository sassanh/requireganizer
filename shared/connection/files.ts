import { type Address, fileProblem, isAddress } from "storage";
import type { FilePersistence, PageFiles } from "storage/persistence";
import { MAX_TEXT_FILE_SIZE, mediaTypeOf } from "workflow";

/** Where a server gives its pages the files of a project: this, then the project's id, then the file's address. */
const FILES_PATH_PREFIX = "/files/";

/** A file of a project, as its path names it. */
export interface FilePlace {
  projectId: string;
  address: Address;
}

const pathOfFile = ({ projectId, address }: FilePlace): string => `${FILES_PATH_PREFIX}${encodeURIComponent(projectId)}/${address}`;

/** The file a path names; null when the path is not one. */
export function fileOfPath(pathname: string): FilePlace | null {
  if (!pathname.startsWith(FILES_PATH_PREFIX)) return null;
  const [projectId = "", address, ...rest] = pathname.slice(FILES_PATH_PREFIX.length).split("/");
  if (projectId === "" || !isAddress(address) || rest.length > 0) return null;
  try {
    return { projectId: decodeURIComponent(projectId), address };
  } catch {
    return null;
  }
}

const answer = (status: number, text: string): Response =>
  new Response(text, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });

/** Give a page of this server a project's file, or keep the one it sends: the page is one the server let in already. */
export async function answerFileRequest(files: FilePersistence, { projectId, address }: FilePlace, request: Request): Promise<Response> {
  switch (request.method) {
    case "GET": {
      const bytes = await files.read(projectId, address);
      if (bytes == null) return answer(404, "The project keeps no such file.");
      return new Response(bytes, {
        headers: {
          "content-type": mediaTypeOf(bytes),
          // An address names the same bytes for good.
          "cache-control": "private, max-age=86400, immutable",
          // The file shows only in this host's own pages, and never as a page of its own.
          "content-security-policy": "default-src 'none'; sandbox",
          "cross-origin-resource-policy": "same-origin",
          "x-content-type-options": "nosniff",
        },
      });
    }
    case "PUT": {
      // Told by the length it gives, so that no larger one is ever read; a text file is the largest a project keeps.
      const length = request.headers.get("content-length");
      if (length == null) return answer(411, "The request does not give the file's length.");
      if (Number(length) > MAX_TEXT_FILE_SIZE) return answer(413, `A file has at most ${MAX_TEXT_FILE_SIZE} bytes.`);
      const bytes = new Uint8Array(await request.arrayBuffer());
      const problem = await fileProblem(address, bytes);
      if (problem != null) return answer(400, problem);
      await files.write(projectId, address, bytes);
      return new Response(null, { status: 204 });
    }
    default:
      return new Response(null, { status: 405, headers: { allow: "GET, PUT" } });
  }
}

/** The files as a page reaches them on the server that served it. */
export const servedFiles: PageFiles = {
  read: async (projectId, address) => {
    const response = await fetch(pathOfFile({ projectId, address }), { redirect: "error" });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`The server answered ${response.status} for the file ${address}.`);
    return new Uint8Array(await response.arrayBuffer());
  },
  // `fetch` does not tell how much of a request has left the page.
  write: (projectId, address, bytes, onSent) =>
    new Promise((resolve, reject) => {
      const request = new XMLHttpRequest();
      request.upload.onprogress = ({ loaded, total }) => onSent?.(loaded / total);
      request.onload = () => {
        if (request.status === 204) resolve();
        else reject(new Error(`The server answered ${request.status} to the file ${address}: ${request.responseText}`));
      };
      request.onerror = () => reject(new Error(`The file ${address} did not reach the server.`));
      request.open("PUT", pathOfFile({ projectId, address }));
      request.send(bytes);
    }),
};
