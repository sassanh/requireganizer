import type { SqlStorage } from "@cloudflare/workers-types/index";

import type { ObjectStub } from "cloudflare/env";
import { INTERNAL, internalErrorOf, internalRequest, type InternalError } from "cloudflare/internal";
import { UserFacingError } from "lib/errors";
import {
  type DeleteOptions,
  type ProjectMeta,
  ProjectOpenError,
  ProjectStorageError,
} from "lib/projectStorage";
import type { FilePersistence, PersistenceAdapter, ProjectPersistence, ProjectWrite, RecordPersistence, StorageTraits } from "storage/persistence/adapter";

/** A new project as the index hands it to the object that is to keep it: the write, less the state its pieces make. */
export type CreateRequest = Omit<ProjectWrite, "state">;

/** A project's name and time, as its object tells the index after a change. */
export interface ProjectTouch {
  id: string;
  name: string;
  updatedAt: string;
}

/** One row per project the account holds, in the order they were made. */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS listed_project (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
`;

/** The error another object answered with, thrown again as the class the session and the page tell apart. */
function rebuiltError({ name, message }: InternalError): Error {
  switch (name) {
    case "ProjectOpenError":
      return new ProjectOpenError(message);
    case "ProjectStorageError":
      return new ProjectStorageError(message);
    default:
      return new UserFacingError(message);
  }
}

/**
 * The list of a signed-in spec owner's projects, kept in their index, while
 * each project is kept in an object of its own. Creating, renaming and
 * deleting a project is done in that project's object, then written to the
 * list; the index never holds a project itself, so it opens none.
 */
export class IndexPersistence implements PersistenceAdapter {
  readonly traits: StorageTraits = { singleProject: false, name: "the hosted store", writesAtOnce: true };
  readonly outsideChanges = null;
  private readonly sql: SqlStorage;
  private readonly projectObject: (projectId: string) => ObjectStub;
  private readonly account: () => string;
  private readonly now: () => Date;

  constructor(
    sql: SqlStorage,
    options: { projectObject: (projectId: string) => ObjectStub; account: () => string; now?: () => Date },
  ) {
    this.sql = sql;
    this.projectObject = options.projectObject;
    this.account = options.account;
    this.now = options.now ?? (() => new Date());
    sql.exec(SCHEMA);
  }

  /** Whether the account holds the project. */
  holds(projectId: string): boolean {
    return this.sql.exec("SELECT id FROM listed_project WHERE id = ?", projectId).toArray().length > 0;
  }

  /** Keep the name and time a project's object told, for a project the list holds. */
  touch({ id, name, updatedAt }: ProjectTouch): void {
    this.sql.exec("UPDATE listed_project SET name = ?, updated_at = ? WHERE id = ?", name, updatedAt, id);
  }

  /**
   * Send a project's object a request, throwing what it refused with. With
   * `goneIsDone`, an object that no longer holds the project counts as having
   * done what was asked, as a delete it already did before the list heard.
   */
  private async send(projectId: string, path: string, body: unknown, options: { goneIsDone?: boolean } = {}): Promise<void> {
    const response = await this.projectObject(projectId).fetch(
      internalRequest(path, this.account(), { projectId, body }),
    );
    if (response.ok || (options.goneIsDone === true && response.status === 404)) {
      await response.arrayBuffer();
      return;
    }
    const error = await internalErrorOf(response);
    throw error == null ? new ProjectStorageError(`The project's object answered ${response.status}.`) : rebuiltError(error);
  }

  private refuse(): never {
    throw new ProjectStorageError("The project list holds no project to open: each opens from its own address.");
  }

  readonly projects: ProjectPersistence = {
    list: async (): Promise<ProjectMeta[]> =>
      this.sql
        .exec<{ id: string; name: string; updated_at: string }>(
          "SELECT id, name, updated_at FROM listed_project ORDER BY created_at, rowid",
        )
        .toArray()
        .map(({ id, name, updated_at }) => ({ id, name, updatedAt: updated_at })),
    load: async () => this.refuse(),
    create: async (write) => {
      const { id, name } = write.project;
      if (this.holds(id)) throw new ProjectStorageError("A project with this id already exists.");
      const created: CreateRequest = {
        project: write.project,
        address: write.address,
        pieces: write.pieces,
        writing: write.writing,
        written: write.written,
        overOutsideChange: false,
      };
      await this.send(id, INTERNAL.create, created);
      const now = this.now().toISOString();
      this.sql.exec(
        "INSERT INTO listed_project (id, name, updated_at, created_at) VALUES (?, ?, ?, ?)",
        id,
        name,
        now,
        now,
      );
    },
    write: async () => this.refuse(),
    rename: async (projectId, name) => {
      if (!this.holds(projectId)) throw new ProjectStorageError("That project no longer exists.");
      await this.send(projectId, INTERNAL.rename, { name });
      this.sql.exec("UPDATE listed_project SET name = ? WHERE id = ?", name, projectId);
    },
    delete: async (projectId, options: DeleteOptions = {}) => {
      // A delete the object did whose answer never reached the list leaves the row behind; deleting again lets it go.
      if (this.holds(projectId)) await this.send(projectId, INTERNAL.delete, { closeOpen: options.closeOpen === true }, { goneIsDone: true });
      this.sql.exec("DELETE FROM listed_project WHERE id = ?", projectId);
    },
  };

  readonly record: RecordPersistence = {
    load: async () => null,
    pieceAddresses: async () => [],
    readPiece: async () => null,
    deletePieces: async () => {},
  };

  readonly files: FilePersistence = {
    read: async () => null,
    write: async () => this.refuse(),
    link: async () => null,
    list: async () => [],
    delete: async () => {},
  };
}
