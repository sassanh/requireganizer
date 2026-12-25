/**
 * The most bytes an image of a thread has: an agent is shown it in base64,
 * several to an answer, which a Durable Object holds whole.
 */
export const MAX_IMAGE_SIZE = 1_125_000;

/** The most bytes a text file of a thread has: a Durable Object holds it whole to give an agent a part of it. */
export const MAX_TEXT_FILE_SIZE = 5_000_000;

/** The type of the image a file's bytes are, told by how they start, for the types both pages and AI models read; null for any other file. */
export function imageTypeOf(bytes: Uint8Array): string | null {
  const start = String.fromCharCode(...bytes.subarray(0, 12));
  if (start.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
  if (start.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (start.startsWith("GIF87a") || start.startsWith("GIF89a")) return "image/gif";
  if (start.startsWith("RIFF") && start.slice(8) === "WEBP") return "image/webp";
  return null;
}

/** The text a file's bytes are in UTF-8; null for an empty file, and for one that is no text. */
export function textOf(bytes: Uint8Array): string | null {
  if (bytes.length === 0) return null;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return text.includes("\0") ? null : text;
  } catch {
    return null;
  }
}

/** The media type a file of a thread is given to a page as: its image type, or plain text, as threads keep no other. */
export const mediaTypeOf = (bytes: Uint8Array): string => imageTypeOf(bytes) ?? "text/plain; charset=utf-8";
