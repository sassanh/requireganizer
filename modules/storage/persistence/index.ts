export type {
  ClientPersistence,
  OutsideChanges,
  PersistenceAdapter,
  PiecesReadAtOnce,
  ProjectPersistence,
  ProjectWrite,
  RecordPersistence,
  StorageTraits,
} from "./adapter";
export { MemoryPersistenceAdapter } from "./memoryAdapter";
export { WebPersistenceAdapter, webPersistence } from "./webAdapter";

// The file adapter is not exported here: it uses Node modules, and the browser
// build imports this barrel. The project server imports it from
// "storage/persistence/fileAdapter".
