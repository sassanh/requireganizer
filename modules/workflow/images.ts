/** An image thread messages hold: its bytes in base64, and the type those bytes are. */
export interface MessageImage {
  mimeType: string;
  data: string;
}

/**
 * The longest base64 text an image is kept as: a row of a Durable Object's
 * storage, which holds one image, takes at most 2 MB.
 */
export const MAX_IMAGE_LENGTH = 1_500_000;

/** How many images one message takes: a Durable Object, whose memory is 128 MB, holds them all at once as it takes the message. */
export const MOST_MESSAGE_IMAGES = 10;

/** How the base64 text of each type of image starts, for the types both pages and AI models read. */
const IMAGE_STARTS: readonly (readonly [string, RegExp])[] = [
  ["image/png", /^iVBORw0KGgo/],
  ["image/jpeg", /^\/9j\//],
  ["image/gif", /^R0lGOD[dl]/],
  ["image/webp", /^UklGR.{6}XRUJQ/],
];

/** The image a base64 text holds, its type told by its bytes; null for any other text, or one too long to keep. */
export function parseImage(text: unknown): MessageImage | null {
  if (typeof text !== "string" || text.length > MAX_IMAGE_LENGTH || !/^[A-Za-z0-9+/]+={0,2}$/.test(text)) return null;
  const type = IMAGE_STARTS.find(([, start]) => start.test(text));
  return type == null ? null : { mimeType: type[0], data: text };
}
