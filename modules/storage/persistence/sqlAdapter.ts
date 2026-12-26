import {
  PROJECT_DELETE_ERROR_MESSAGE,
  PROJECT_SAVE_ERROR_MESSAGE,
  type ProjectIdentity,
  type ProjectMeta,
  ProjectStorageError,
} from "lib/projectStorage";
import {
  type Address,
  type BesideProject,
  type BesideProjectKey,
  NOTHING_BESIDE,
  PieceStore,
  parseProjectRecord,
  projectDocument,
  type ProjectRecord,
} from "storage";

import type {
  FilePersistence,
  PersistenceAdapter,
  ProjectPersistence,
  ProjectWrite,
  RecordPersistence,
  StorageTraits,
} from "./adapter";
import { HEAD_PART, isPartsHead, joinParts, partsOf } from "./recordParts";

/** A value a SQL statement binds or returns. */
export type SqlValue = string | number | ArrayBuffer | null;

/** A row a SQL statement returns, by column. */
export type SqlRow = Record<string, SqlValue>;

/** The SQL a host holds, such as a Durable Object's SQLite database. */
export interface HostedSql {
  exec(query: string, ...bindings: SqlValue[]): Iterable<SqlRow>;
}

/**
 * The host's storage: its SQL, and the transaction every statement of one
 * write runs in, so a write is kept whole or not at all.
 */
export interface HostedSqlStorage {
  readonly sql: HostedSql;
  transactionSync<Result>(work: () => Result): Result;
}

/**
 * The project's one row, its record's row, rows for the parts of each value
 * the record keeps beside the project, and a row per piece. The record's
 * values can each be large and grow, so each is kept in parts, and a part
 * longer than a row holds in several rows, rather than in the record's row.
 * `record_value` holds values as they were stored before, one row each,
 * until each is written again. A piece is kept as the bytes every
 * other adapter keeps, because its address is the hash of those bytes; the
 * whole project is its pieces, never one value, so a project larger than a
 * value's limit is still held whole.
 */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS project (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS record (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  last_written TEXT,
  writing TEXT
);
CREATE TABLE IF NOT EXISTS record_value (
  name TEXT PRIMARY KEY,
  value TEXT
);
CREATE TABLE IF NOT EXISTS record_part (
  name TEXT NOT NULL,
  part TEXT NOT NULL,
  chunk INTEGER NOT NULL,
  text TEXT NOT NULL,
  PRIMARY KEY (name, part, chunk)
);
CREATE TABLE IF NOT EXISTS piece (
  address TEXT PRIMARY KEY,
  bytes TEXT NOT NULL
);
`;

/** How many pieces one statement writes or deletes, under the host's bound-parameter limit. */
const PIECES_PER_STATEMENT = 40;

/**
 * The record's values: the history, what modules keep beside the project
 * and what they keep for its other imports. Each is kept in parts, a row
 * per part, and a part longer than a row may hold in rows of its own, so no
 * value outgrows a row and a write rewrites only the parts that changed.
 * Values stored before that, whole in `record_value`, are read from there
 * until next written.
 */
const RECORD_VALUES: readonly (keyof ProjectRecord)[] = [
  "history",
  ...(Object.keys(NOTHING_BESIDE) as (keyof BesideProject)[]),
  "otherImports",
];

/** The most characters one row of a part holds: well under the host's limit on a row, however many bytes a character takes. */
const PART_CHUNK = 500_000;

/** A record value as last stored or read: its head's text, null for no value, and each part, the very value it was stored from. */
interface StoredParts {
  head: string | null;
  parts: ReadonlyMap<string, unknown>;
}

function isRecordValue(name: string): name is keyof ProjectRecord {
  return (RECORD_VALUES as readonly string[]).includes(name);
}

function addressOf(column: SqlValue): Address | null {
  return typeof column === "string" ? column : null;
}

/**
 * A `PersistenceAdapter` over a host's SQL, such as a Durable Object's
 * SQLite database. The host holds one project: its identity, its record and
 * its pieces. The pieces are the project: opening it puts the state the
 * record names back together from them, so storage never keeps a second copy
 * of the project that could disagree with its history.
 *
 * A write is one transaction: its pieces, its record and its identity are
 * kept together, so storage never holds a record naming what it does not
 * hold. Nothing but Requireganizer changes the store, so the project never
 * changes outside it, and the identity in its row is the one last written.
 */
export class SqlPersistenceAdapter implements PersistenceAdapter {
  readonly traits: StorageTraits = { singleProject: true, name: "the hosted store", writesAtOnce: true };
  readonly outsideChanges = null;
  private readonly storage: HostedSqlStorage;
  private readonly now: () => Date;
  /**
   * Each record value as last stored or read, by name; one not here is
   * written whole the next time, over whatever is stored for it. A value is
   * replaced, never changed in place, so a part that is the value it was
   * stored from is stored as it is and is not written again.
   */
  private readonly storedParts = new Map<keyof ProjectRecord, StoredParts>();

  readonly files: FilePersistence;

  /** `files` keeps the project's files, which are too large for the SQL. */
  constructor(storage: HostedSqlStorage, options: { files: FilePersistence; now?: () => Date }) {
    this.storage = storage;
    this.files = options.files;
    this.now = options.now ?? (() => new Date());
    this.storage.sql.exec(SCHEMA);
  }

  private rows(query: string, ...bindings: SqlValue[]): SqlRow[] {
    return [...this.storage.sql.exec(query, ...bindings)];
  }

  /** The project's identity and time; null when the store holds no project. */
  private readProject(): ProjectMeta | null {
    const row = this.rows("SELECT id, name, updated_at FROM project LIMIT 1")[0];
    const id = row?.id;
    const name = row?.name;
    const updatedAt = row?.updated_at;
    if (typeof id !== "string" || typeof name !== "string" || typeof updatedAt !== "string") return null;
    return { id, name, updatedAt };
  }

  /** The project's record; null when it has none. */
  private readRecord(): ProjectRecord | null {
    const row = this.rows("SELECT last_written, writing FROM record WHERE id = 1")[0];
    if (row == null) return null;
    const values = new Map<string, unknown>();
    for (const [name, texts] of this.partTexts()) {
      const head = JSON.parse(texts.get(HEAD_PART) ?? "null") as unknown;
      if (!isPartsHead(head)) continue;
      const parts = new Map([...texts].flatMap(([part, text]) => (part === HEAD_PART ? [] : [[part, JSON.parse(text) as unknown] as const])));
      values.set(name, joinParts(head, parts));
      if (isRecordValue(name)) this.storedParts.set(name, { head: texts.get(HEAD_PART)!, parts });
    }
    for (const old of this.rows("SELECT name, value FROM record_value")) {
      if (typeof old.name !== "string" || values.has(old.name)) continue;
      values.set(old.name, typeof old.value === "string" ? (JSON.parse(old.value) as unknown) : null);
      if (isRecordValue(old.name)) this.storedParts.delete(old.name);
    }
    // One entry per name the record defines, so a value added beside the project is read without naming it here.
    const beside = Object.fromEntries(Object.keys(NOTHING_BESIDE).map((name) => [name, values.get(name) ?? null])) as unknown as BesideProject;
    return parseProjectRecord({
      lastWritten: addressOf(row.last_written),
      lastWrittenIdentity: this.readProject(),
      writing: addressOf(row.writing),
      history: values.get("history") ?? null,
      ...beside,
      otherImports: values.get("otherImports") ?? null,
    });
  }

  /** The text of every stored part of every record value, its rows joined, by value and part. */
  private partTexts(): Map<string, Map<string, string>> {
    const texts = new Map<string, Map<string, string>>();
    for (const row of this.rows("SELECT name, part, text FROM record_part ORDER BY name, part, chunk")) {
      if (typeof row.name !== "string" || typeof row.part !== "string" || typeof row.text !== "string") continue;
      const parts = texts.get(row.name) ?? new Map<string, string>();
      parts.set(row.part, (parts.get(row.part) ?? "") + row.text);
      texts.set(row.name, parts);
    }
    return texts;
  }

  /**
   * Store one part's text, over what was stored for it, in as many rows as it
   * needs: each row it had is updated in place, and only rows it no longer
   * needs are removed, so a part rewritten at its length writes a row per
   * row and adds or removes none.
   */
  private writePart(name: string, part: string, text: string): void {
    const chunks = Math.max(1, Math.ceil(text.length / PART_CHUNK));
    for (let chunk = 0; chunk < chunks; chunk += 1) {
      this.storage.sql.exec(
        `INSERT INTO record_part (name, part, chunk, text) VALUES (?, ?, ?, ?)
         ON CONFLICT(name, part, chunk) DO UPDATE SET text = excluded.text`,
        name,
        part,
        chunk,
        text.slice(chunk * PART_CHUNK, (chunk + 1) * PART_CHUNK),
      );
    }
    this.storage.sql.exec("DELETE FROM record_part WHERE name = ? AND part = ? AND chunk >= ?", name, part, chunks);
  }

  /**
   * Store a record value, writing only the parts it does not share with the
   * value last stored, and removing those it no longer has. Runs within the
   * caller's transaction; returns what is stored once it holds.
   */
  private writeValue(name: keyof ProjectRecord, value: unknown): StoredParts {
    const previous = this.storedParts.get(name) ?? null;
    if (previous == null) {
      this.storage.sql.exec("DELETE FROM record_part WHERE name = ?", name);
      this.storage.sql.exec("DELETE FROM record_value WHERE name = ?", name);
    }
    if (value == null) {
      if (previous?.head != null) this.storage.sql.exec("DELETE FROM record_part WHERE name = ?", name);
      return { head: null, parts: new Map() };
    }
    const { head, parts } = partsOf(value);
    const headText = JSON.stringify(head);
    if (previous?.head !== headText) this.writePart(name, HEAD_PART, headText);
    for (const [part, entry] of parts) {
      if (previous?.parts.has(part) === true && previous.parts.get(part) === entry) continue;
      this.writePart(name, part, JSON.stringify(entry) ?? "null");
    }
    for (const part of previous?.parts.keys() ?? []) {
      if (!parts.has(part)) this.storage.sql.exec("DELETE FROM record_part WHERE name = ? AND part = ?", name, part);
    }
    return { head: headText, parts };
  }

  /** Write the record and each of its values; returns what is stored of each, for `storedParts` once the transaction holds. */
  private writeRecord(record: ProjectRecord): (readonly [keyof ProjectRecord, StoredParts])[] {
    this.storage.sql.exec(
      `INSERT INTO record (id, last_written, writing) VALUES (1, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         last_written = excluded.last_written,
         writing = excluded.writing`,
      record.lastWritten,
      record.writing,
    );
    return RECORD_VALUES.map((name) => [name, this.writeValue(name, record[name])] as const);
  }

  /**
   * Store one beside value in rows of its own, so that keeping it writes
   * nothing of the project. The record stays as it is otherwise, naming the
   * state it named before.
   */
  private writeBeside(projectId: string, name: BesideProjectKey, value: unknown): void {
    const project = this.readProject();
    if (project == null || project.id !== projectId) {
      throw new ProjectStorageError(`${this.traits.name} holds no project to keep that beside.`);
    }
    if (this.rows("SELECT id FROM record WHERE id = 1").length === 0) {
      throw new ProjectStorageError(`${this.traits.name} holds no record to keep that beside in.`);
    }
    let stored: StoredParts;
    try {
      stored = this.storage.transactionSync(() => this.writeValue(name, value));
    } catch (error) {
      throw new ProjectStorageError(PROJECT_SAVE_ERROR_MESSAGE, error);
    }
    this.storedParts.set(name, stored);
  }

  private writePieces(pieces: ProjectWrite["pieces"]): void {
    for (let start = 0; start < pieces.length; start += PIECES_PER_STATEMENT) {
      const chunk = pieces.slice(start, start + PIECES_PER_STATEMENT);
      const placeholders = chunk.map(() => "(?, ?)").join(", ");
      const values = chunk.flatMap(([address, bytes]) => [address, bytes]);
      this.storage.sql.exec(`INSERT OR IGNORE INTO piece (address, bytes) VALUES ${placeholders}`, ...values);
    }
  }

  /** Write the pieces, the record and the identity in one transaction. */
  private store(write: ProjectWrite, creating: boolean): void {
    try {
      const written = this.storage.transactionSync(() => {
        if (creating && this.readProject() != null) {
          throw new ProjectStorageError(`${this.traits.name} already holds a project.`);
        }
        this.writePieces(write.pieces);
        const values = this.writeRecord(write.written);
        this.storage.sql.exec(
          `INSERT INTO project (id, name, updated_at) VALUES (?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET name = excluded.name, updated_at = excluded.updated_at`,
          write.project.id,
          write.project.name,
          this.now().toISOString(),
        );
        return values;
      });
      for (const [name, stored] of written) this.storedParts.set(name, stored);
    } catch (error) {
      if (error instanceof ProjectStorageError) throw error;
      throw new ProjectStorageError(PROJECT_SAVE_ERROR_MESSAGE, error);
    }
  }

  private readPiece(address: Address): string | null {
    const row = this.rows("SELECT bytes FROM piece WHERE address = ?", address)[0];
    return typeof row?.bytes === "string" ? row.bytes : null;
  }

  /** The project's identity with the address of the state the record names, last written or being written; null when the store holds no such project. */
  private storedProject(projectId: string): { identity: ProjectIdentity; address: Address } | null {
    const project = this.readProject();
    if (project == null || project.id !== projectId) return null;
    const row = this.rows("SELECT last_written, writing FROM record WHERE id = 1")[0];
    if (row == null) return null;
    const { lastWritten, writing } = parseProjectRecord({ lastWritten: row.last_written ?? null, writing: row.writing ?? null });
    const address = lastWritten ?? writing;
    return address == null ? null : { identity: { id: project.id, name: project.name }, address };
  }

  readonly projects: ProjectPersistence = {
    list: async () => {
      const project = this.readProject();
      return project == null ? [] : [project];
    },
    load: async (projectId) => {
      const stored = this.storedProject(projectId);
      if (stored == null) return null;
      const pieces = new PieceStore((address) => this.readPiece(address));
      pieces.adoptStored(stored.address);
      return { identity: stored.identity, document: projectDocument(pieces.stateAt(stored.address)) };
    },
    create: async (write) => this.store(write, true),
    write: async (write) => this.store(write, false),
    rename: async (projectId, name) => {
      const project = this.readProject();
      if (project == null || project.id !== projectId) throw new ProjectStorageError(`${this.traits.name} holds no such project.`);
      try {
        this.storage.sql.exec("UPDATE project SET name = ? WHERE id = ?", name, projectId);
      } catch (error) {
        throw new ProjectStorageError(PROJECT_SAVE_ERROR_MESSAGE, error);
      }
    },
    delete: async (projectId) => {
      try {
        // The files first: a failure leaves the project, whose deletion can be asked for again.
        await this.files.delete(projectId, (await this.files.list(projectId)).map(({ address }) => address));
        this.storage.transactionSync(() => {
          for (const table of ["project", "record", "record_value", "record_part", "piece"]) this.storage.sql.exec(`DELETE FROM ${table}`);
        });
        this.storedParts.clear();
      } catch (error) {
        throw new ProjectStorageError(PROJECT_DELETE_ERROR_MESSAGE, error);
      }
    },
  };

  readonly record: RecordPersistence = {
    load: async () => this.readRecord(),
    writeBeside: (projectId, name, value) => this.writeBeside(projectId, name, value),
    pieceAddresses: async () =>
      this.rows("SELECT address FROM piece").flatMap((row) =>
        typeof row.address === "string" ? [row.address] : [],
      ),
    readPiece: async (_projectId, address) => this.readPiece(address),
    readsAtOnce: {
      storedProject: (projectId) => this.storedProject(projectId),
      readPiece: (_projectId, address) => this.readPiece(address),
    },
    deletePieces: async (_projectId, addresses) => {
      for (let start = 0; start < addresses.length; start += PIECES_PER_STATEMENT) {
        const chunk = addresses.slice(start, start + PIECES_PER_STATEMENT);
        this.storage.sql.exec(
          `DELETE FROM piece WHERE address IN (${chunk.map(() => "?").join(", ")})`,
          ...chunk,
        );
      }
    },
  };
}
