import { InvalidJsonError, isRecord } from "lib/json";
import type { ProjectIdentity } from "lib/projectStorage";

import { type Address, isAddress } from "./address";
import type { ProjectState } from "./projectState";

/**
 * What modules keep beside a project, each under its own key, apart from
 * its history: storage holds each whole and never reads it.
 */
export interface BesideProject {
  /** The Agents module's agents of the project. */
  agents: unknown;
  /** The Delegation module's threads waiting for an agent and what goes with them. */
  delegation: unknown;
  /** The Cascades module's record of each thread's cascade: its writes, its findings, choices and pointers, its Review answers and its requests to park. */
  cascades: unknown;
  /** The Modules module's arrangement of the project's modules. */
  modules: unknown;
}

export type BesideProjectKey = keyof BesideProject;

export const NOTHING_BESIDE: BesideProject = { agents: null, delegation: null, cascades: null, modules: null };

/**
 * What modules keep beside a project for each import in place of it, by the
 * key `importKey` gives, each as it was when the project was last there: an
 * import brings values of its own, so the project has the ones of the import
 * its state came from, wherever its history takes it.
 */
export type BesideByImport = Readonly<Record<string, BesideProject>>;

/** The key a state's import has among those a record keeps values for; a state before any import has one too. */
export const importKey = ({ importId }: Pick<ProjectState, "importId">): string => importId ?? "";

/**
 * The writes of a project its record names: the state and the identity last
 * written for certain, and those being written while a write is under way.
 * An identity is null when none is known, as in a record stored before
 * records held one.
 */
export interface RecordedWrites {
  lastWritten: Address | null;
  lastWrittenIdentity: ProjectIdentity | null;
  writing: Address | null;
  writingIdentity: ProjectIdentity | null;
}

export const NOTHING_WRITTEN: RecordedWrites = { lastWritten: null, lastWrittenIdentity: null, writing: null, writingIdentity: null };

/** What a record says of the project's writes, apart from the rest it holds. */
export function recordedWrites({ lastWritten, lastWrittenIdentity, writing, writingIdentity }: RecordedWrites): RecordedWrites {
  return { lastWritten, lastWrittenIdentity, writing, writingIdentity };
}

/**
 * What storage keeps beside a project, never in it: the writes it made of
 * it, the project's history, what modules keep beside the state the history
 * is at, and what they keep for each other import its history still reaches,
 * all but the writes held whole and never read.
 */
export interface ProjectRecord extends BesideProject, RecordedWrites {
  history: unknown;
  otherImports: BesideByImport;
}

/**
 * The records of one write of `project` at the state `address`, after the
 * writes `before`: the one kept while it is under way, which names it as
 * being written, and the one kept once it is done, which names it as last
 * written.
 */
export function recordsOfWrite(
  project: ProjectIdentity,
  address: Address,
  before: RecordedWrites,
  kept: Omit<ProjectRecord, keyof RecordedWrites>,
): { writing: ProjectRecord; written: ProjectRecord } {
  return {
    writing: { ...before, writing: address, writingIdentity: project, ...kept },
    written: { lastWritten: address, lastWrittenIdentity: project, writing: null, writingIdentity: null, ...kept },
  };
}

/**
 * The record once Requireganizer gave the stored project another name and
 * wrote nothing else of it: the name counts as written, while anything else
 * that differs from what was written still reads as an outside change.
 */
export function renamedRecord(record: ProjectRecord, project: ProjectIdentity): ProjectRecord {
  const renamed = (identity: ProjectIdentity | null): ProjectIdentity => ({ id: identity?.id ?? project.id, name: project.name });
  return {
    ...record,
    lastWrittenIdentity: renamed(record.lastWrittenIdentity),
    writingIdentity: record.writing == null ? null : renamed(record.writingIdentity),
  };
}

/** The values stored for each other import, each the very object read, so that a storage recognizes one it stored; none where nothing is stored. */
function besideByImport(value: unknown): BesideByImport {
  const stored = value ?? {};
  if (!isRecord(stored) || !Object.values(stored).every(isRecord)) throw new InvalidJsonError("The project's record otherImports must hold an object for each import.");
  return stored as BesideByImport;
}

/** The record as stored; its history and what modules keep beside it stay as they were stored, for those who keep them to read. */
export function parseProjectRecord(value: unknown): ProjectRecord {
  if (!isRecord(value)) throw new InvalidJsonError("The project's record must be an object.");
  const address = (key: "lastWritten" | "writing"): Address | null => {
    const entry = value[key];
    if (entry === null) return null;
    if (!isAddress(entry)) throw new InvalidJsonError(`The project's record ${key} must be an address or null.`);
    return entry;
  };
  const identity = (key: "lastWrittenIdentity" | "writingIdentity"): ProjectIdentity | null => {
    const entry = value[key] ?? null;
    if (entry === null) return null;
    if (!isRecord(entry) || typeof entry.id !== "string" || typeof entry.name !== "string") {
      throw new InvalidJsonError(`The project's record ${key} must hold an id and a name, or be null.`);
    }
    return { id: entry.id, name: entry.name };
  };
  return {
    lastWritten: address("lastWritten"),
    lastWrittenIdentity: identity("lastWrittenIdentity"),
    writing: address("writing"),
    writingIdentity: identity("writingIdentity"),
    history: value.history ?? null,
    agents: value.agents ?? null,
    delegation: value.delegation ?? null,
    cascades: value.cascades ?? null,
    modules: value.modules ?? null,
    otherImports: besideByImport(value.otherImports),
  };
}
