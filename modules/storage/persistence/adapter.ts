import type { DeleteOptions, ProjectIdentity, ProjectMeta } from "lib/projectStorage";
import type { Address, BesideProjectKey, FileBytes, OutsideChange, ProjectRecord, ProjectState } from "storage";

/**
 * Everything one write of a project stores: the project, the pieces its
 * record names that storage does not hold yet, and the record.
 */
export interface ProjectWrite {
  project: ProjectIdentity;
  state: ProjectState;
  /** The state's address. */
  address: Address;
  pieces: readonly (readonly [Address, string])[];
  /** The record while the project is written: it names the state as being written. */
  writing: ProjectRecord;
  /** The record once the project is written: it names the state as last written. */
  written: ProjectRecord;
  /**
   * The spec owner chose to write this over a stored project changed
   * outside Requireganizer. Without it, a storage that has outside changes
   * refuses to replace one, as `refusalToReplace` says.
   */
  overOutsideChange: boolean;
}

/** A stored project as its storage reads it: the identity stored with it, and its document, for `parseProject` to read. */
export interface LoadedProject {
  identity: ProjectIdentity;
  document: unknown;
}

/**
 * The stored projects. A storage that writes in steps writes the pieces
 * first, then `writing`, then the project, then `written`; one that writes
 * in a transaction writes the project, pieces and `written` together.
 *
 * A read issued after a write to the same project observes that write.
 */
export interface ProjectPersistence {
  /**
   * Every stored project, oldest first. Resolves `[]` when nothing is stored
   * or storage is unavailable.
   */
  list(): Promise<ProjectMeta[]>;

  /** One stored project; null when nothing is stored for it. Rejects when it cannot be read. */
  load(projectId: string): Promise<LoadedProject | null>;

  /**
   * Store a project that storage does not hold yet. Rejects with
   * `ProjectStorageError`, storing nothing, when it already holds one by
   * that id, or when the storage holds one project and has it.
   */
  create(write: ProjectWrite): Promise<void>;

  /**
   * Write a project over what is stored, the name in its identity included.
   * Rejects with `ProjectStorageError` when it could not be stored.
   *
   * Adapters must not reorder writes for the same project. One in a page
   * issues the write before the returned promise is created, so a final
   * flush during page unload stores it; one in a process that waits for its
   * writes before ending, such as a server, may issue it later.
   */
  write(write: ProjectWrite): Promise<void>;

  /**
   * Give a stored project another name, writing nothing else of it but the
   * name its record says was written, so the new one reads as no outside
   * change. Rejects with `ProjectStorageError` when it holds no such project
   * or cannot keep the name.
   */
  rename(projectId: string, name: string): Promise<void>;

  /**
   * Remove everything stored for the project: itself, its record, its
   * pieces and its files. A storage whose project is a file a person keeps,
   * such as one in a repository, never removes that file: it rejects while
   * the file is there, and once the file is gone it removes the rest.
   * `options` are for a storage that keeps each project where another
   * session serves it: it passes them to that session.
   */
  delete(projectId: string, options?: DeleteOptions): Promise<void>;
}

/**
 * The record and pieces stored beside each project. Only the project's
 * authority reads them; no client reaches them.
 */
export interface RecordPersistence {
  /** The project's stored record; null when it has none. Rejects when it cannot be read. */
  load(projectId: string): Promise<ProjectRecord | null>;
  /**
   * Store one value the record keeps beside the project without writing the
   * project itself, for a storage that keeps each beside value whole in a row
   * of its own: keeping one then writes no snapshot of the project. Such a
   * storage stores the value before this returns, so a caller that answers a
   * request after keeping it cannot lose it, and throws when it cannot store
   * it. A storage that does not keep beside values on their own has none of
   * this; its beside values go with the next project write.
   */
  writeBeside?(projectId: string, name: BesideProjectKey, value: unknown): void;
  /** The address of every piece stored for the project. */
  pieceAddresses(projectId: string): Promise<Address[]>;
  /** One stored piece's bytes; null when it is not stored. */
  readPiece(projectId: string, address: Address): Promise<string | null>;
  /**
   * Reading the stored project and its pieces before each read returns, for
   * a storage that does so cheaply, such as a host's SQLite. With it, the
   * session puts the stored state together from its pieces itself, reading
   * each once, and reads a piece's bytes when it needs them, to bring a state
   * back or write one, rather than holding them.
   */
  readsAtOnce?: PiecesReadAtOnce;
  deletePieces(projectId: string, addresses: readonly Address[]): Promise<void>;
}

/** A file as its storage lists it. */
export interface StoredFile {
  address: Address;
  /** When it was last written, in milliseconds since the epoch. */
  writtenAt: number;
}

/**
 * The files messages name, images and text files, each project's own: the same file
 * in two projects is kept twice, so a project's files go with it. The page
 * reads and writes them itself, not through the project's host.
 */
export interface FilePersistence {
  /** A file's bytes; null when the project keeps none at the address. */
  read(projectId: string, address: Address): Promise<FileBytes | null>;
  /** Keep a file. One kept already is written again, so it counts as written now. */
  write(projectId: string, address: Address, bytes: FileBytes): Promise<void>;
  /** Where a program outside, such as a coding agent, downloads a file from, for at least the next minutes; null for a storage none reaches. */
  link(projectId: string, address: Address): Promise<string | null>;
  /** Every file kept for the project. */
  list(projectId: string): Promise<StoredFile[]>;
  delete(projectId: string, addresses: readonly Address[]): Promise<void>;
}

/** The files as a page reaches them. */
export interface PageFiles extends Pick<FilePersistence, "read"> {
  /** Keep a file, as `FilePersistence` does; `onSent` hears the share of it that has left the page, as a long one goes. */
  write(projectId: string, address: Address, bytes: FileBytes, onSent?: (fraction: number) => void): Promise<void>;
}

/** A project and its pieces as a storage that reads them at once reads them. */
export interface PiecesReadAtOnce {
  /**
   * The project `projects.load` would read, by its identity and the address
   * of its state: the project is that state's pieces. Null when nothing is
   * stored for the project. Throws when it cannot be read.
   */
  storedProject(projectId: string): { identity: ProjectIdentity; address: Address } | null;
  /** One stored piece's bytes; null when it is not stored. */
  readPiece(projectId: string, address: Address): string | null;
}

/** What the interface needs to know about a storage to describe it. */
export interface StorageTraits {
  /** The storage holds one project; there is no project list to choose from. */
  singleProject: boolean;
  /** How messages name the storage, such as "browser storage". */
  name: string;
  /**
   * A write is cheap and done before it returns, as in a host's SQLite: the
   * project is written with each change rather than after a pause, so a
   * process that stops loses nothing that was changed.
   */
  writesAtOnce?: boolean;
}

/**
 * Changes made to the stored project outside Requireganizer, by the one
 * rule `storedProjectChange` applies to the stored project and its record.
 * While one stands, the adapter refuses to write over it, so neither project
 * is lost.
 */
export interface OutsideChanges {
  /**
   * Watch the stored project a session has open. Calls `listener` with the
   * change once it is first read, then whenever it differs from the last
   * one, null once the stored project is again one Requireganizer wrote,
   * and each time a write is refused over it. Returns a function that stops
   * watching.
   */
  watch(projectId: string, listener: (change: OutsideChange | null) => void): () => void;
}

/**
 * All persistence the application needs, grouped by concern. Every member
 * is asynchronous so a project can also live in files served by a local
 * process or in a remote Durable Object.
 */
export interface PersistenceAdapter {
  readonly traits: StorageTraits;
  readonly projects: ProjectPersistence;
  readonly record: RecordPersistence;
  readonly files: FilePersistence;
  /** Null for a storage nothing but Requireganizer writes. */
  readonly outsideChanges: OutsideChanges | null;
}

/** The storage operations a client may ask the host for. */
export interface ClientPersistence {
  readonly traits: StorageTraits;
  readonly projects: Pick<ProjectPersistence, "list">;
}
