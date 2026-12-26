export type {
  ClientPersistence,
  FilePersistence,
  LoadedProject,
  OutsideChanges,
  PageFiles,
  PersistenceAdapter,
  PiecesReadAtOnce,
  ProjectPersistence,
  ProjectWrite,
  RecordPersistence,
  StorageTraits,
  StoredFile,
} from "./adapter";
export { MemoryPersistenceAdapter } from "./memoryAdapter";
export { memoryFiles } from "./memoryFiles";
export { WebPersistenceAdapter, webPersistence } from "./webAdapter";

// The file adapter is not exported here: it uses Node modules, and the browser
// build imports this barrel. The project server imports it from
// "storage/persistence/fileAdapter".
