import type { ServerStop } from "connection";
import { isRecord } from "lib/json";
import { hostedJson, type HostedJsonStore } from "storage/persistence/hostedJson";

const STARTS_KEY = "starts";

const MINUTE_MS = 60_000;

/** How many starts within how many minutes stop the next one: a server that crashes soon after each start, and one that crashes now and then. */
const LIMITS = [
  { starts: 3, minutes: 1 },
  { starts: 5, minutes: 10 },
];

/** What the object's storage keeps of its starts: when the late ones were, and the stop, once there were too many. */
interface KeptStarts {
  starts: string[];
  stop: ServerStop | null;
}

function parseStop(value: unknown): ServerStop | null {
  if (!isRecord(value) || typeof value.starts !== "number" || typeof value.minutes !== "number" || typeof value.at !== "string") return null;
  return { starts: value.starts, minutes: value.minutes, at: value.at };
}

function parseKept(value: unknown): KeptStarts {
  if (!isRecord(value) || !Array.isArray(value.starts)) return { starts: [], stop: null };
  return { starts: value.starts.filter((at) => typeof at === "string"), stop: parseStop(value.stop) };
}

/**
 * Count one start of a project's server, before it opens the project, and
 * say whether it may: null when it may, else the stop. Opening reads the
 * whole project, and a server that crashes is started again by whoever
 * connects again, so one that keeps crashing would read it without end. Once
 * stopped it stays so, however long, until `tryAgain`, the spec owner's
 * choice, forgets the starts before this one.
 */
export function countStart(store: HostedJsonStore, options: { tryAgain: boolean; now?: Date }): ServerStop | null {
  const now = options.now ?? new Date();
  const stored = hostedJson(store, STARTS_KEY);
  const kept = options.tryAgain ? { starts: [], stop: null } : parseKept(stored.held);
  if (kept.stop != null) return kept.stop;
  const within = (minutes: number) => kept.starts.filter((at) => now.getTime() - Date.parse(at) < minutes * MINUTE_MS);
  const passed = LIMITS.map(({ starts, minutes }) => ({ limit: starts, starts: within(minutes).length, minutes })).find(({ limit, starts }) => starts >= limit);
  const stop = passed == null ? null : { starts: passed.starts, minutes: passed.minutes, at: now.toISOString() };
  const longest = Math.max(...LIMITS.map(({ minutes }) => minutes));
  stored.write({ starts: stop == null ? [...within(longest), now.toISOString()] : [], stop } satisfies KeptStarts);
  return stop;
}
