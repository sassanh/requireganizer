/**
 * The most bytes an image of a thread has: an agent is shown it in base64,
 * several to an answer, which a Durable Object holds whole.
 */
export const MAX_IMAGE_SIZE = 1_125_000;

/** The type of the image a file's bytes are, told by how they start, for the types both pages and AI models read; null for any other file. */
export function imageTypeOf(bytes: Uint8Array): string | null {
  const start = String.fromCharCode(...bytes.subarray(0, 12));
  if (start.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
  if (start.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (start.startsWith("GIF87a") || start.startsWith("GIF89a")) return "image/gif";
  if (start.startsWith("RIFF") && start.slice(8) === "WEBP") return "image/webp";
  return null;
}
