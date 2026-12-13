/** The JSON a host keeps under a key, such as a Durable Object's SQLite database. */
export interface HostedJsonStore {
  get(key: string): string | null;
  put(key: string, value: string): void;
}

/** JSON kept in a hosted store under one key, such as the spec owner's templates. */
export interface HostedJson {
  /** What the store held when it was read; undefined when it held nothing, or what it held could not be read. */
  readonly held: unknown;
  /** Write a value; throws when the store cannot keep it. */
  write(value: unknown): void;
}

/**
 * The JSON a hosted store keeps under one key, read once before the host
 * starts. A write is kept at once, since the host's own saves return nothing
 * and cannot wait for it.
 */
export function hostedJson(store: HostedJsonStore, key: string): HostedJson {
  const source = store.get(key);
  let held: unknown;
  try {
    held = source == null ? undefined : JSON.parse(source);
  } catch {
    held = undefined;
  }
  return {
    held,
    write(value) {
      store.put(key, JSON.stringify(value));
    },
  };
}
