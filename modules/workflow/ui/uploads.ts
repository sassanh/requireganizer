"use client";

import { createContext } from "react";

/** Where the upload of a file stands: the share of it that has left the page, or that it failed. */
export type UploadState = { sent: number } | "failed";

/** The uploads of files added to thread messages, each by the address messages name the file by. An observer sees each change. */
export interface ThreadUploads {
  /** Where the upload of a file to the open project stands; null once it is done, and for a file that needs none. */
  stateOf(address: string): UploadState | null;
  /** Upload a file whose upload failed again. */
  retry(address: string): void;
}

export const threadUploadsContext = createContext<ThreadUploads | null>(null);
