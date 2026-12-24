"use client";

import { createContext } from "react";

import { UserFacingError } from "lib/errors";

import { type MessageImage, parseImage } from "../images";

/** The images of thread messages, as the page keeps them, each by the address messages name it by. */
export interface ThreadImages {
  /** Hold an image, sent with the message that names it, and return its address. */
  add(image: MessageImage): string;
  /** The image at an address, while the page holds it. */
  heldAt(address: string): MessageImage | null;
  /** The image at an address; null for one the project does not keep. */
  read(address: string): Promise<MessageImage | null>;
}

export const threadImagesContext = createContext<ThreadImages | null>(null);

/** An image's data as an address an element shows it from. */
export const imageSource = ({ mimeType, data }: MessageImage): string => `data:${mimeType};base64,${data}`;

/** The longest side of an image kept, in pixels: AI models take no longer one beside many others. */
const LONGEST_SIDE = 2000;

/** How an image too large to keep as it is is written instead: without loss where that is short enough, else as a JPEG. */
const ENCODINGS: readonly (readonly [string, number?])[] = [["image/png"], ["image/jpeg", 0.9], ["image/jpeg", 0.75]];

/** How much smaller an image gets each time none of the encodings makes it short enough. */
const SHRINK = 0.75;

/** The base64 text of a data URL. */
const base64Of = (url: string): string => url.slice(url.indexOf(",") + 1);

function dataUrlOf(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error("The file could not be read."));
    reader.readAsDataURL(file);
  });
}

async function decoded(file: File): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    if (image.naturalWidth === 0 || image.naturalHeight === 0) throw new Error("The image has no size.");
    return image;
  } catch (error) {
    throw new UserFacingError(`“${file.name}” could not be read as an image. Add a PNG, JPEG, GIF or WebP image.`, error);
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** An image drawn at a share of its size, on white where it is see-through and the encoding cannot be. */
function encoded(image: HTMLImageElement, scale: number, [type, quality]: readonly [string, number?]): MessageImage | null {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const context = canvas.getContext("2d");
  if (context == null) throw new Error("The browser gives no canvas to draw the image on.");
  if (type === "image/jpeg") {
    context.fillStyle = "white";
    context.fillRect(0, 0, canvas.width, canvas.height);
  }
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return parseImage(base64Of(canvas.toDataURL(type, quality)));
}

/**
 * The image a file holds, as a thread keeps it: as it is while it is of a
 * type threads keep, no longer than `LONGEST_SIDE` and short enough, else
 * drawn again, as large as fits. Throws for a file that is no image.
 */
export async function messageImageOf(file: File): Promise<MessageImage> {
  const image = await decoded(file);
  const fits = Math.min(1, LONGEST_SIDE / Math.max(image.naturalWidth, image.naturalHeight));
  const asItIs = fits === 1 ? parseImage(base64Of(await dataUrlOf(file))) : null;
  if (asItIs != null) return asItIs;
  for (let scale = fits; ; scale *= SHRINK) {
    for (const encoding of ENCODINGS) {
      const drawn = encoded(image, scale, encoding);
      if (drawn != null) return drawn;
    }
  }
}
