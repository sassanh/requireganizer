// Kept apart from sessions.ts: it reads and writes a store a server holds,
// which a page keeps in memory instead.
import { isRecord } from "lib/json";
import { hostedJson, type HostedJsonStore } from "storage/persistence/hostedJson";

import type { SessionsSource } from "../sessions";

const SESSIONS_KEY = "agent sessions";

function readStored(value: unknown): Map<string, string> {
  if (!isRecord(value)) return new Map();
  return new Map(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
}

/**
 * Session ids kept in the store a host holds, such as a Durable Object's: one
 * map for every project, by the hash the project keeps of each, as a server
 * keeps it in a file. The project itself holds only the hash, never a session
 * id. The stored map is read before the host starts, so a session closed
 * before the host restarted is found again, and a remembered id is kept in the
 * store before it is kept in memory.
 */
export function hostedSessions(hosted: HostedJsonStore): SessionsSource {
  const stored = hostedJson(hosted, SESSIONS_KEY);
  const ids = readStored(stored.held);
  return {
    idOf: (hash) => ids.get(hash) ?? null,
    remember(hash, id) {
      if (ids.get(hash) === id) return;
      const next = new Map(ids).set(hash, id);
      stored.write(Object.fromEntries(next));
      ids.set(hash, id);
    },
  };
}
