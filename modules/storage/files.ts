import { base64Of, bytesOfBase64 } from "lib/base64";
import { UserFacingError } from "lib/errors";
import { InvalidJsonError, isRecord, parseJson } from "lib/json";
import { filesIn, imageTypeOf, MAX_IMAGE_SIZE, MAX_TEXT_FILE_SIZE, textOf } from "workflow";

import { type Address, addressOfFile, type FileBytes, isAddress } from "./address";
import { serializeCanonical } from "./canonicalJson";
import type { ProjectState } from "./projectState";

/** What keeps a project from keeping bytes as the file at an address; null for nothing. */
export async function fileProblem(address: Address, bytes: FileBytes): Promise<string | null> {
  const isImage = imageTypeOf(bytes) != null;
  const most = isImage ? MAX_IMAGE_SIZE : MAX_TEXT_FILE_SIZE;
  if (bytes.length > most) return `The file ${address} is larger than ${most} bytes.`;
  if (!isImage && textOf(bytes) == null) return `The file ${address} is neither a PNG, JPEG, GIF or WebP image nor text in UTF-8.`;
  if ((await addressOfFile(bytes)) !== address) return `The file ${address} is damaged.`;
  return null;
}

/** Each file the texts of messages name, once. */
export function filesNamedIn(texts: readonly string[]): Address[] {
  return [...new Set(texts.flatMap((text) => filesIn(text).map(({ address }) => address)))].filter(isAddress);
}

/** The key an export holds the files its messages name under: each file's bytes in base64, by its address. */
const FILES = "files";

/**
 * An export with the files its messages name, each as `read` gives it: a
 * host writes the export without them, since they may take more memory than
 * it has, and the page puts them in. A file the project no longer keeps is
 * left out.
 */
export async function exportWithFiles(text: string, read: (address: Address) => Promise<FileBytes | null>): Promise<string> {
  const document = parseJson(text, "The export") as Record<string, unknown> & ProjectState;
  const threads = [document.productLevel, ...document.modules.map(({ content }) => content)].flatMap((content) => content.threads);
  const named = filesNamedIn(threads.flatMap(({ messages }) => messages.map((message) => message.text)));
  if (named.length === 0) return text;
  const files = await Promise.all(
    named.map(async (address) => {
      const bytes = await read(address);
      return bytes == null ? [] : [[address, base64Of(bytes)] as const];
    }),
  );
  return serializeCanonical({ ...document, [FILES]: Object.fromEntries(files.flat()) });
}

/** An exported file as the page takes it apart: the export as its host takes it, and the files its messages name. */
export interface ExportApart {
  text: string;
  files: ReadonlyMap<Address, FileBytes>;
}

/**
 * Take the files out of an exported file. A text that is no JSON object goes
 * to the host as it is, which says what is wrong with it; a file it holds
 * that no project keeps is refused here.
 */
export async function exportApart(text: string, fileName: string): Promise<ExportApart> {
  let document: unknown;
  try {
    document = parseJson(text, fileName);
  } catch (error) {
    if (error instanceof InvalidJsonError) return { text, files: new Map() };
    throw error;
  }
  if (!isRecord(document) || !(FILES in document)) return { text, files: new Map() };
  const { [FILES]: held, ...rest } = document;
  const refused = (problem: string) =>
    new UserFacingError(`${fileName} was not imported, and nothing changed. ${problem} Import a file this version of Requireganizer exported.`);
  if (!isRecord(held)) throw refused(`The project's ${FILES} must be an object.`);
  const files = new Map<Address, FileBytes>();
  for (const [address, encoded] of Object.entries(held)) {
    const bytes = typeof encoded === "string" ? bytesOfBase64(encoded) : null;
    const problem = bytes == null ? `The file ${address} is not in base64.` : await fileProblem(address, bytes);
    if (problem != null) throw refused(problem);
    files.set(address, bytes!);
  }
  return { text: JSON.stringify(rest), files };
}
