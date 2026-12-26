import { type ProjectMeta, ProjectStorageError } from "lib/projectStorage";
import { type Address, parseProjectRecord, projectDocument, type ProjectRecord, renamedRecord, serializeCompact } from "storage";

import type { FilePersistence, PersistenceAdapter, ProjectPersistence, ProjectWrite, RecordPersistence } from "./adapter";
import { memoryFiles } from "./memoryFiles";

interface MemoryProject {
  meta: ProjectMeta;
  source: string;
  record: string;
  pieces: Map<Address, string>;
}

/**
 * A `PersistenceAdapter` that keeps projects in memory, for steps that need
 * a storage without a browser or files. It stores the bytes the other
 * storages store, so what it returns is a copy, as theirs is, and a write
 * stores the project, its pieces and its record together, as browser
 * storage does.
 */
export class MemoryPersistenceAdapter implements PersistenceAdapter {
  readonly traits = { singleProject: false, name: "memory" };
  readonly outsideChanges = null;
  private readonly stored = new Map<string, MemoryProject>();
  private readonly now: () => Date;
  readonly files: FilePersistence;

  constructor(options: { now?: () => Date } = {}) {
    this.now = options.now ?? (() => new Date());
    this.files = memoryFiles(this.now);
  }

  private store(write: ProjectWrite, existing: MemoryProject | undefined): void {
    const pieces = new Map(existing?.pieces);
    for (const [address, bytes] of write.pieces) pieces.set(address, bytes);
    this.stored.set(write.project.id, {
      meta: { ...write.project, updatedAt: this.now().toISOString() },
      source: serializeCompact(projectDocument(write.state)),
      record: serializeCompact(write.written),
      pieces,
    });
  }

  readonly projects: ProjectPersistence = {
    list: async () => [...this.stored.values()].map(({ meta }) => ({ ...meta })),
    load: async (projectId) => {
      const project = this.stored.get(projectId);
      if (project == null) return null;
      const { id, name } = project.meta;
      return { identity: { id, name }, document: JSON.parse(project.source) as unknown };
    },
    create: async (write) => {
      if (this.stored.has(write.project.id)) throw new ProjectStorageError("The project already exists.");
      this.store(write, undefined);
    },
    write: async (write) => {
      this.store(write, this.stored.get(write.project.id));
    },
    rename: async (projectId, name) => {
      const project = this.stored.get(projectId);
      if (project == null) throw new ProjectStorageError("The project does not exist.");
      project.meta = { ...project.meta, name };
      project.record = serializeCompact(renamedRecord(parseProjectRecord(JSON.parse(project.record)), { id: projectId, name }));
    },
    delete: async (projectId) => {
      this.stored.delete(projectId);
      await this.files.delete(projectId, (await this.files.list(projectId)).map(({ address }) => address));
    },
  };

  readonly record: RecordPersistence = {
    load: async (projectId): Promise<ProjectRecord | null> => {
      const project = this.stored.get(projectId);
      return project == null ? null : parseProjectRecord(JSON.parse(project.record));
    },
    pieceAddresses: async (projectId) => [...(this.stored.get(projectId)?.pieces.keys() ?? [])],
    readPiece: async (projectId, address) => this.stored.get(projectId)?.pieces.get(address) ?? null,
    deletePieces: async (projectId, addresses) => {
      const pieces = this.stored.get(projectId)?.pieces;
      for (const address of addresses) pieces?.delete(address);
    },
  };
}
