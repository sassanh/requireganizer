import { UserFacingError } from "lib/errors";
import {
  PROJECT_DELETE_ERROR_MESSAGE,
  PROJECT_SAVE_ERROR_MESSAGE,
  type ProjectMeta,
  ProjectStorageError,
} from "lib/projectStorage";
import {
  type Address,
  type FileBytes,
  invalidProjectProblem,
  type OutsideChange,
  parseProject,
  parseProjectRecord,
  PieceStore,
  projectDocument,
  type ProjectRecord,
  type RecordedWrites,
  recordedWrites,
  refusalToReplace,
  renamedRecord,
  serializeCompact,
  type StoredProject,
  storedProjectChange,
} from "storage";

import type { FilePersistence, OutsideChanges, PersistenceAdapter, ProjectPersistence, ProjectWrite, RecordPersistence, StoredFile } from "./adapter";

const DATABASE_NAME = "requireganizer-projects";
const DATABASE_VERSION = 2;
/** Each project's identity and times, keyed by its id. */
const PROJECTS = "projects";
/** Each project's bytes, keyed by its id. */
const DOCUMENTS = "documents";
/** Each project's record, keyed by its id. */
const RECORDS = "histories";
/** Each project's pieces, keyed by its id and the piece's address. */
const PIECES = "pieces";
/** Each project's files, keyed by its id and the file's address. */
const FILES = "files";
const WRITTEN_STORES = [PROJECTS, DOCUMENTS, RECORDS, PIECES];
const ALL_STORES = [...WRITTEN_STORES, FILES];

/** How often a watched project is read again for changes made outside Requireganizer, so that one is told within two seconds. */
const OUTSIDE_CHANGE_CHECK_MS = 1_000;

interface FileRecord {
  bytes: FileBytes;
  writtenAt: number;
}

interface ProjectRow extends ProjectMeta {
  createdAt: string;
}

/** A stored document's text, with the address of the state it holds, or what reading it threw. */
type ReadDocument = { source: string } & ({ address: Address } | { error: unknown });

function readDocument(source: string): ReadDocument {
  try {
    return { source, address: new PieceStore().addressOf(parseProject(JSON.parse(source))) };
  } catch (error) {
    return { source, error };
  }
}

/**
 * What is held in memory of the open project, to tell a change made outside
 * Requireganizer: clearing the browser's storage clears the stored record
 * too, so only what is held here still says what was written.
 */
interface OpenProject {
  readonly projectId: string;
  /** The writes the record named when it was last read or written; null for a project without a record, undefined until it is read. */
  writes: RecordedWrites | null | undefined;
  /** The document last read or written, so that one that did not change is compared as text only; null until then. */
  document: ReadDocument | null;
}

/** The open project while it is watched for changes made outside Requireganizer. */
interface Watch {
  readonly projectId: string;
  readonly listener: (change: OutsideChange | null) => void;
  /** The change the listener was told last; undefined until it was told of one or of none. */
  told: OutsideChange | null | undefined;
  checking: boolean;
  /** The last check could not read storage. */
  failing: boolean;
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed."));
  });
}

/** The record a stored text holds; null when there is none or it cannot be read, so there is nothing to compare with. */
function readableRecord(source: string | undefined): ProjectRecord | null {
  if (source == null) return null;
  try {
    return parseProjectRecord(JSON.parse(source));
  } catch {
    return null;
  }
}

function transactionComplete(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("IndexedDB transaction failed."));
    transaction.onabort = () => reject(transaction.error ?? new Error("IndexedDB transaction was aborted."));
  });
}

/** Every key of one project's pieces, or of its files. */
function keysOf(projectId: string): IDBKeyRange {
  return IDBKeyRange.bound([projectId], [projectId, []]);
}

/**
 * A `PersistenceAdapter` over the browser's IndexedDB. A write stores the
 * project, its pieces, its record and its entry in the project list in one
 * transaction, so storage never holds one without the others.
 *
 * Another program or tab may change or remove the stored project, and
 * clearing the site's data removes it. Whether it did is decided by
 * `storedProjectChange` from what storage holds and what is held in memory
 * of the open project: `outsideChanges` reports such a change as it is
 * found, and a write over one is refused, within its own transaction, unless
 * the spec owner chose it.
 */
export class WebPersistenceAdapter implements PersistenceAdapter {
  readonly traits = { singleProject: false, name: "browser storage" };
  private database: IDBDatabase | null = null;
  private opening: Promise<IDBDatabase> | null = null;
  private openProject: OpenProject | null = null;
  private watched: Watch | null = null;

  private open(): Promise<IDBDatabase> {
    if (this.opening != null) return this.opening;
    if (typeof indexedDB === "undefined") return Promise.reject(new Error("IndexedDB is unavailable."));
    this.opening = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
      request.onupgradeneeded = () => {
        const database = request.result;
        for (const name of ALL_STORES) {
          if (!database.objectStoreNames.contains(name)) {
            database.createObjectStore(name, name === PROJECTS ? { keyPath: "id" } : undefined);
          }
        }
      };
      request.onsuccess = () => {
        const database = request.result;
        // The next use opens the database again, once it was closed, as clearing the site's data does, or is to go.
        const letGo = () => {
          if (this.database !== database) return;
          this.database = null;
          this.opening = null;
        };
        database.onclose = letGo;
        database.onversionchange = () => {
          database.close();
          letGo();
        };
        this.database = database;
        resolve(database);
      };
      request.onerror = () => reject(request.error ?? new Error("Could not open browser storage."));
    });
    // A failed open is tried again next time.
    this.opening.catch(() => {
      this.opening = null;
    });
    return this.opening;
  }

  /**
   * Run `work` in a transaction over the given stores. While the database is
   * open, the transaction starts before this returns, so transactions keep
   * the order they were asked for in, even during page unload.
   */
  private transact<Result>(
    stores: readonly string[],
    mode: IDBTransactionMode,
    work: (transaction: IDBTransaction) => Promise<Result> | Result,
  ): Promise<Result> {
    const run = async (database: IDBDatabase): Promise<Result> => {
      const transaction = database.transaction([...stores], mode);
      // The work first, so that what it does on completion is done before anything that waits for this.
      const [result] = await Promise.all([work(transaction), transactionComplete(transaction)]);
      return result;
    };
    return this.database != null ? run(this.database) : this.open().then(run);
  }

  /** What is held of the open project, which from then on is the one `projectId` names. */
  private openProjectOf(projectId: string): OpenProject {
    if (this.openProject?.projectId !== projectId) this.openProject = { projectId, writes: undefined, document: null };
    return this.openProject;
  }

  /** Hold nothing of the project any more, such as once it is deleted. */
  private letGoOfProject(projectId: string): void {
    if (this.openProject?.projectId === projectId) this.openProject = null;
  }

  /**
   * Read the stored project within a transaction and give it to `take` inside
   * the last request's callback. Transactions run in the order they were
   * issued, so what is held of the project then goes with what was read,
   * without the writes issued after. Every request is issued before this
   * returns, so what the caller issues next runs after them.
   */
  private readStored(transaction: IDBTransaction, open: OpenProject, take: (stored: StoredProject, row: ProjectRow | undefined) => void): void {
    const { projectId } = open;
    const row = transaction.objectStore(PROJECTS).get(projectId) as IDBRequest<ProjectRow | undefined>;
    const record = open.writes === undefined ? (transaction.objectStore(RECORDS).get(projectId) as IDBRequest<string | undefined>) : null;
    const document = transaction.objectStore(DOCUMENTS).get(projectId) as IDBRequest<string | undefined>;
    document.onsuccess = () => {
      if (open.writes === undefined) {
        const stored = readableRecord(record?.result);
        open.writes = stored == null ? null : recordedWrites(stored);
      }
      take(this.storedProject(open, row.result, document.result), row.result);
    };
  }

  /** The stored project as the rule for outside changes reads it. */
  private storedProject(open: OpenProject, row: ProjectRow | undefined, source: string | undefined): StoredProject {
    if (row == null || source == null) return { kind: "missing" };
    if (open.document?.source !== source) open.document = readDocument(source);
    const read = open.document;
    const { id, name } = row;
    return "error" in read
      ? { kind: "unreadable", problem: invalidProjectProblem(name, read.error) }
      : { kind: "readable", address: read.address, identity: { id, name } };
  }

  /**
   * Store a project in one transaction whose reads and writes are issued
   * together, but for its row, which keeps when the project was created. A
   * new one is refused where one is stored already, any other where
   * `refusalToReplace` says so.
   */
  private async store(write: ProjectWrite, creating: boolean): Promise<void> {
    const { project } = write;
    const open = creating ? null : this.openProjectOf(project.id);
    try {
      const source = serializeCompact(projectDocument(write.state));
      const record = serializeCompact(write.written);
      await this.transact(WRITTEN_STORES, "readwrite", (transaction) => {
        const projects = transaction.objectStore(PROJECTS);
        const putRow = (existing: ProjectRow | undefined): void => {
          const now = new Date().toISOString();
          const row: ProjectRow = { ...project, createdAt: existing?.createdAt ?? now, updatedAt: now };
          projects.put(row);
        };
        const allowed = new Promise<void>((resolve, reject) => {
          if (open == null) {
            const lookup = projects.get(project.id) as IDBRequest<ProjectRow | undefined>;
            lookup.onsuccess = () => {
              if (lookup.result == null) putRow(undefined);
              else transaction.abort();
              resolve();
            };
            return;
          }
          this.readStored(transaction, open, (stored, row) => {
            const writes = open.writes ?? null;
            const refusal = refusalToReplace(stored, writes, write, this.traits.name);
            if (refusal == null) {
              putRow(row);
              resolve();
              return;
            }
            transaction.abort();
            this.tell(project.id, storedProjectChange(stored, writes));
            reject(refusal);
          });
          // As it completes, before any later transaction reads what it wrote.
          transaction.addEventListener("complete", () => {
            open.writes = recordedWrites(write.written);
            open.document = { source, address: write.address };
          });
        });
        transaction.objectStore(DOCUMENTS).put(source, project.id);
        transaction.objectStore(RECORDS).put(record, project.id);
        const pieces = transaction.objectStore(PIECES);
        for (const [address, bytes] of write.pieces) pieces.put(bytes, [project.id, address]);
        return allowed;
      });
    } catch (error) {
      throw error instanceof UserFacingError ? error : new ProjectStorageError(PROJECT_SAVE_ERROR_MESSAGE, error);
    }
  }

  /** Tell whoever watches the project of its outside change, or that it has none. */
  private tell(projectId: string, change: OutsideChange | null): void {
    const watch = this.watched;
    if (watch?.projectId !== projectId) return;
    watch.told = change;
    watch.listener(change);
  }

  /** Read the watched project again and tell of its outside change when it is not the one told last. */
  private async checkOutsideChange(watch: Watch): Promise<void> {
    if (watch.checking) return;
    watch.checking = true;
    const open = this.openProjectOf(watch.projectId);
    try {
      await this.transact(open.writes === undefined ? [PROJECTS, DOCUMENTS, RECORDS] : [PROJECTS, DOCUMENTS], "readonly", (transaction) =>
        this.readStored(transaction, open, (stored) => {
          if (this.watched !== watch) return;
          const change = storedProjectChange(stored, open.writes ?? null);
          if (JSON.stringify(change) !== JSON.stringify(watch.told)) this.tell(watch.projectId, change);
        }),
      );
      watch.failing = false;
    } catch (error) {
      // Storage that cannot be read says nothing of the project; the next check tries again.
      if (!watch.failing) console.error(`Could not check ${this.traits.name} for changes made outside Requireganizer.`, error);
      watch.failing = true;
    } finally {
      watch.checking = false;
    }
  }

  readonly outsideChanges: OutsideChanges = {
    watch: (projectId, listener) => {
      const watch: Watch = { projectId, listener, told: undefined, checking: false, failing: false };
      this.watched = watch;
      const check = () => void this.checkOutsideChange(watch);
      const timer = setInterval(check, OUTSIDE_CHANGE_CHECK_MS);
      // A hidden page's timers may wait for much longer.
      const checkOnceVisible = () => {
        if (document.visibilityState === "visible") check();
      };
      document.addEventListener("visibilitychange", checkOnceVisible);
      check();
      return () => {
        clearInterval(timer);
        document.removeEventListener("visibilitychange", checkOnceVisible);
        if (this.watched !== watch) return;
        this.watched = null;
        this.letGoOfProject(projectId);
      };
    },
  };

  readonly projects: ProjectPersistence = {
    list: async () => {
      try {
        const records = await this.transact([PROJECTS], "readonly", (transaction) =>
          requestResult(transaction.objectStore(PROJECTS).getAll() as IDBRequest<ProjectRow[]>),
        );
        return records
          .sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id))
          .map(({ id, name, updatedAt }) => ({ id, name, updatedAt }));
      } catch {
        return [];
      }
    },
    load: async (projectId) => {
      const [row, source] = await this.transact([PROJECTS, DOCUMENTS], "readonly", (transaction) =>
        Promise.all([
          requestResult(transaction.objectStore(PROJECTS).get(projectId) as IDBRequest<ProjectRow | undefined>),
          requestResult(transaction.objectStore(DOCUMENTS).get(projectId) as IDBRequest<string | undefined>),
        ]),
      );
      if (row == null || source == null) return null;
      const { id, name } = row;
      try {
        return { identity: { id, name }, document: JSON.parse(source) as unknown };
      } catch (error) {
        throw new UserFacingError(invalidProjectProblem(name, error), error);
      }
    },
    create: (write) => this.store(write, true),
    write: (write) => this.store(write, false),
    rename: async (projectId, name) => {
      try {
        await this.transact([PROJECTS, RECORDS], "readwrite", (transaction) => {
          const projects = transaction.objectStore(PROJECTS);
          const records = transaction.objectStore(RECORDS);
          const row = projects.get(projectId) as IDBRequest<ProjectRow | undefined>;
          const stored = records.get(projectId) as IDBRequest<string | undefined>;
          stored.onsuccess = () => {
            if (row.result == null) {
              transaction.abort();
              return;
            }
            projects.put({ ...row.result, name });
            const record = readableRecord(stored.result);
            if (record != null) records.put(serializeCompact(renamedRecord(record, { id: projectId, name })), projectId);
          };
          transaction.addEventListener("complete", () => this.letGoOfProject(projectId));
        });
      } catch (error) {
        throw new ProjectStorageError(PROJECT_SAVE_ERROR_MESSAGE, error);
      }
    },
    delete: async (projectId) => {
      try {
        await this.transact(ALL_STORES, "readwrite", (transaction) => {
          transaction.objectStore(PROJECTS).delete(projectId);
          transaction.objectStore(DOCUMENTS).delete(projectId);
          transaction.objectStore(RECORDS).delete(projectId);
          transaction.objectStore(PIECES).delete(keysOf(projectId));
          transaction.objectStore(FILES).delete(keysOf(projectId));
          transaction.addEventListener("complete", () => this.letGoOfProject(projectId));
        });
      } catch (error) {
        throw new ProjectStorageError(PROJECT_DELETE_ERROR_MESSAGE, error);
      }
    },
  };

  readonly record: RecordPersistence = {
    load: async (projectId) => {
      const source = await this.transact([RECORDS], "readonly", (transaction) =>
        requestResult(transaction.objectStore(RECORDS).get(projectId) as IDBRequest<string | undefined>),
      );
      const record = source == null ? null : parseProjectRecord(JSON.parse(source));
      this.openProjectOf(projectId).writes = record == null ? null : recordedWrites(record);
      return record;
    },
    pieceAddresses: async (projectId) => {
      const keys = await this.transact([PIECES], "readonly", (transaction) =>
        requestResult(transaction.objectStore(PIECES).getAllKeys(keysOf(projectId))),
      );
      return keys.map((key) => (key as [string, string])[1]);
    },
    readPiece: async (projectId, address) => {
      const bytes = await this.transact([PIECES], "readonly", (transaction) =>
        requestResult(transaction.objectStore(PIECES).get([projectId, address]) as IDBRequest<string | undefined>),
      );
      return bytes ?? null;
    },
    deletePieces: async (projectId, addresses) => {
      await this.transact([PIECES], "readwrite", (transaction) => {
        const pieces = transaction.objectStore(PIECES);
        for (const address of addresses) pieces.delete([projectId, address]);
      });
    },
  };

  readonly files: FilePersistence = {
    read: async (projectId, address) => {
      const file = await this.transact([FILES], "readonly", (transaction) =>
        requestResult(transaction.objectStore(FILES).get([projectId, address]) as IDBRequest<FileRecord | undefined>),
      );
      return file?.bytes ?? null;
    },
    write: (projectId, address, bytes) =>
      this.transact([FILES], "readwrite", (transaction) => {
        const file: FileRecord = { bytes, writtenAt: Date.now() };
        transaction.objectStore(FILES).put(file, [projectId, address]);
      }),
    link: async () => null,
    list: (projectId) =>
      this.transact([FILES], "readonly", (transaction) => {
        // One at a time, so that their bytes are never all held at once.
        const request = transaction.objectStore(FILES).openCursor(keysOf(projectId));
        const files: StoredFile[] = [];
        return new Promise((resolve, reject) => {
          request.onsuccess = () => {
            const cursor = request.result;
            if (cursor == null) {
              resolve(files);
              return;
            }
            files.push({ address: (cursor.key as [string, string])[1], writtenAt: (cursor.value as FileRecord).writtenAt });
            cursor.continue();
          };
          request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed."));
        });
      }),
    delete: (projectId, addresses) =>
      this.transact([FILES], "readwrite", (transaction) => {
        const files = transaction.objectStore(FILES);
        for (const address of addresses) files.delete([projectId, address]);
      }),
  };
}

/** The application's browser-storage adapter. */
export const webPersistence = new WebPersistenceAdapter();
