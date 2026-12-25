"use client";

import { createContext } from "react";

import { UserFacingError } from "lib/errors";

import { imageTypeOf, MAX_IMAGE_SIZE, MAX_TEXT_FILE_SIZE, textOf } from "../messageFiles";
import { FileType } from "../threads";

/** The files of thread messages, as the page keeps them, each by the address messages name it by. */
export interface ThreadFiles {
  /** Hold a file for a message to name, by its bytes, and resolve to its address. */
  add(bytes: Uint8Array<ArrayBuffer>): Promise<string>;
  /** Where an element shows the file at an address from, while the page holds it. */
  sourceOf(address: string): string | null;
  /** Where an element shows the file at an address from, once it is read; null for one the project does not keep. */
  read(address: string): Promise<string | null>;
}

export const threadFilesContext = createContext<ThreadFiles | null>(null);

/** The longest side of an image kept, in pixels: AI models take no longer one beside many others. */
const LONGEST_SIDE = 2000;

/** How an image too large to keep as it is is written instead: without loss where that is small enough, else as a JPEG. */
const ENCODINGS: readonly (readonly [string, number?])[] = [["image/png"], ["image/jpeg", 0.9], ["image/jpeg", 0.75]];

/** How much smaller an image gets each time none of the encodings makes it small enough. */
const SHRINK = 0.75;

/** The bytes of a file, as a thread keeps an image; null for one of another type, or too large. */
async function keptBytes(file: Blob): Promise<Uint8Array<ArrayBuffer> | null> {
  if (file.size > MAX_IMAGE_SIZE) return null;
  const bytes = new Uint8Array(await file.arrayBuffer());
  return imageTypeOf(bytes) == null ? null : bytes;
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
async function encoded(image: HTMLImageElement, scale: number, [type, quality]: readonly [string, number?]): Promise<Uint8Array<ArrayBuffer> | null> {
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
  const drawn = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));
  return drawn == null ? null : keptBytes(drawn);
}

/**
 * The bytes of the image a file holds, as a thread keeps it: as it is while
 * it is of a type threads keep, no longer than `LONGEST_SIDE` and small
 * enough, else drawn again, as large as fits. Throws for a file that is no
 * image.
 */
async function imageBytesOf(file: File): Promise<Uint8Array<ArrayBuffer>> {
  const image = await decoded(file);
  const fits = Math.min(1, LONGEST_SIDE / Math.max(image.naturalWidth, image.naturalHeight));
  const asItIs = fits === 1 ? await keptBytes(file) : null;
  if (asItIs != null) return asItIs;
  for (let scale = fits; ; scale *= SHRINK) {
    for (const encoding of ENCODINGS) {
      const drawn = await encoded(image, scale, encoding);
      if (drawn != null) return drawn;
    }
  }
}

/** The bytes of a text file, as they are. Throws for a file that is no text, or too large. */
async function textBytesOf(file: File): Promise<Uint8Array<ArrayBuffer>> {
  const bytes = file.size > MAX_TEXT_FILE_SIZE ? null : new Uint8Array(await file.arrayBuffer());
  if (bytes == null || textOf(bytes) == null) throw new UserFacingError(`“${file.name}” could not be attached. Attach an image, or a text file of at most ${MAX_TEXT_FILE_SIZE / 1_000_000} MB.`);
  return bytes;
}

/** Whether a file is an image: by what the browser takes it for, or by its bytes, for one whose name does not say. */
async function isImage(file: File): Promise<boolean> {
  return file.type.startsWith("image/") || imageTypeOf(new Uint8Array(await file.slice(0, 12).arrayBuffer())) != null;
}

/** A file as a thread keeps it: its type, what a message calls it, and its bytes. Throws for one no thread keeps. */
export async function messageFileOf(file: File): Promise<{ type: FileType; name: string; bytes: Uint8Array<ArrayBuffer> }> {
  return (await isImage(file))
    ? { type: FileType.Image, name: file.name.replace(/\.[^.]+$/, ""), bytes: await imageBytesOf(file) }
    : { type: FileType.Text, name: file.name, bytes: await textBytesOf(file) };
}
