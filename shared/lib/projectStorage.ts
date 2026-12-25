import { UserFacingError } from "./errors";

/** A project's identity: who it is and what the spec owner calls it. It is not part of the project's state. */
export interface ProjectIdentity {
  id: string;
  name: string;
}

/** A stored project as a project list shows it. */
export interface ProjectMeta extends ProjectIdentity {
  updatedAt: string;
}

/** What of an import as a new project is done so far. */
export interface ImportProgress {
  /** The share of the file, without its attachments, that has left the page. */
  fileSent: number;
  /** Whether the host built the project from it. */
  built: boolean;
  /** The share of the attachments, the files its messages name, that has left the page; null when it holds none. */
  attachmentsSent: number | null;
}

export class ProjectStorageError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "ProjectStorageError";
  }
}

export const PROJECT_SAVE_ERROR_MESSAGE = "Could not save the project.";
export const PROJECT_DELETE_ERROR_MESSAGE = "Could not delete the project.";

/** Whether a project already has this name: names compare ignoring case and accents. */
export function hasProjectName(projects: readonly ProjectIdentity[], name: string): boolean {
  return projects.some(
    (project) => project.name.localeCompare(name, undefined, { sensitivity: "base" }) === 0,
  );
}

/**
 * The project asked to be deleted is open, here or in a session that serves
 * it to others, such as a page or a coding agent: deleting it closes it
 * there, which the spec owner confirms first.
 */
export class ProjectOpenError extends UserFacingError {
  /** `message` says where the project is open, such as in another tab. */
  constructor(message: string) {
    super(message);
    this.name = "ProjectOpenError";
  }
}

/** Whether a request failed because the project to delete is open. */
export function isProjectOpenError(error: unknown): boolean {
  return error instanceof Error && error.name === "ProjectOpenError";
}

/** What deleting a project may do on the way: close it where it is open. */
export interface DeleteOptions {
  /** Close the project where it is open, for every page and coding agent there, then delete it. */
  closeOpen?: boolean;
}
