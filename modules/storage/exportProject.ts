import { InvalidJsonError, isRecord } from "lib/json";
import { createProjectStore, PRODUCT_LEVEL_ID, workflowOf } from "modules";
import { letGoOfUnnamed, type SignatureRecord, type Thread, type Workflow } from "workflow";

import { serializeCanonical } from "./canonicalJson";
import { parseProject } from "./parseProject";
import { type ModuleContent, projectDocument, type ProjectState, type RegisterContent, type StageContent } from "./projectState";

/** What an export holds besides the product level, every module and their items. */
export interface ExportOptions {
  /**
   * The threads it holds, all or only the open ones, each with or without
   * the times of its messages and resolution; or none.
   */
  threads: { which: "all" | "open"; withTimes: boolean } | "none";
  signatures: "with times" | "without times" | "none";
  /** Whether it holds the project's agents, with which threads and modules they have and which versions they wrote. */
  agents: boolean;
}

/** The whole project, as an export holds it unless asked otherwise. */
export const DEFAULT_EXPORT_OPTIONS: ExportOptions = {
  threads: { which: "all", withTimes: true },
  signatures: "with times",
  agents: true,
};

function exportedThreads(threads: readonly Thread[], options: ExportOptions["threads"]): Thread[] {
  if (options === "none") return [];
  const kept = options.which === "all" ? threads : threads.filter(({ resolution }) => resolution == null);
  if (options.withTimes) return [...kept];
  return kept.map((thread) => ({
    ...thread,
    messages: thread.messages.map((message) => ({ ...message, at: null })),
    resolution: thread.resolution == null ? null : { at: null },
  }));
}

/** A signature as the export holds it: as it is, without its time, or not at all. */
function exportedSignature<Signature extends SignatureRecord>(
  signature: Signature,
  option: ExportOptions["signatures"],
): Signature | null {
  switch (option) {
    case "with times":
      return signature;
    case "without times":
      return { ...signature, at: null };
    case "none":
      return null;
  }
}

function exportedSignatures<Signature extends SignatureRecord>(
  signatures: Readonly<Record<string, Signature>>,
  option: ExportOptions["signatures"],
): Record<string, Signature> {
  return Object.fromEntries(
    Object.entries(signatures).flatMap(([id, signature]) => {
      const exported = exportedSignature(signature, option);
      return exported == null ? [] : [[id, exported]];
    }),
  );
}

/**
 * A register with every signature it records as the export holds it: on its
 * items and, for a stage, on its coverages and on its impacts. Without
 * signatures, an item is unsigned, so a removed item has left its register.
 */
function exportedRegister(workflow: Workflow, id: string, register: RegisterContent | StageContent, option: ExportOptions["signatures"]): RegisterContent | StageContent {
  if (option === "with times") return register;
  return {
    ...register,
    items: register.items.map((item) => ({ ...item, signature: item.signature == null ? null : exportedSignature(item.signature, option) })),
    ...(workflow.storedAsStage<RegisterContent, StageContent>(id, register) ? { coverages: exportedSignatures(register.coverages, option), impacts: exportedSignatures(register.impacts, option) } : {}),
    // An export without signature times holds no time the register became complete either.
    completedAt: null,
  };
}

/** The content of the product level or of a module, by its id, as the export holds it. */
function exportedContent(id: string, content: ModuleContent, options: ExportOptions): ModuleContent {
  return {
    ...content,
    registers: Object.fromEntries(
      Object.entries(content.registers).map(([register, stored]) => [register, exportedRegister(workflowOf(id), register, stored, options.signatures)]),
    ),
    threads: exportedThreads(content.threads, options.threads),
  };
}

/** A thread of an exported state: the module or the product level holding it, by its id, and the thread's id. */
export interface ExportedThread {
  scopeId: string;
  threadId: string;
}

/** Every thread a state holds, in the product level and in each module. */
export function threadsOf(state: ProjectState): ExportedThread[] {
  return [
    ...state.productLevel.threads.map(({ id }) => ({ scopeId: PRODUCT_LEVEL_ID, threadId: id })),
    ...state.modules.flatMap(({ id: scopeId, content }) => content.threads.map(({ id }) => ({ scopeId, threadId: id }))),
  ];
}

/**
 * What an export holds beside the project, worked out from the project the
 * export holds, each as a JSON object, null for none: Cascades' record of the
 * cascades of its threads, which the project cannot be rebuilt into; the
 * project's agents; and Delegation's record of what of its threads, modules
 * and items goes with them.
 */
export interface ExportedBeside {
  cascades: Readonly<Record<string, unknown>> | null;
  agents: unknown;
  delegation: unknown;
}

/** An export that holds nothing beside the project. */
export const NOTHING_EXPORTED_BESIDE: ExportedBeside = { cascades: null, agents: null, delegation: null };

/** What modules keep beside a project, as an export holds it, for the threads the export holds. */
export type BesideOfExport = (exported: ProjectState) => ExportedBeside;

/**
 * Whether an export holds the cascades of its threads. Each keeps the times
 * of its writes, notes and Review answers, so an export without thread times
 * holds none; and each cascade's changes are read against signatures, so an
 * export without signatures, whose every change reads as unsigned, holds
 * none either.
 */
function keepsCascades(options: ExportOptions): boolean {
  return options.threads !== "none" && options.threads.withTimes && options.signatures !== "none";
}

/** The keys an export holds what it keeps beside the project under, beside the project's own keys. */
const BESIDE_KEYS = ["cascades", "agents", "delegation"] as const satisfies readonly (keyof ExportedBeside)[];

/**
 * The bytes of an export of a state: the project with the threads and
 * signatures the options leave in, and, beside it, what `besideOf` keeps of
 * it, through the one serializer, so two exports with the same options
 * differ only where the project did. It never holds the history or restore
 * points, which are not part of a state; the cascades it holds keep each
 * version their changes took an item through, which reading them needs.
 */
export function buildExport(state: ProjectState, options: ExportOptions, besideOf?: BesideOfExport): string {
  const exported = createProjectStore(
    {
      ...state,
      productLevel: exportedContent(PRODUCT_LEVEL_ID, state.productLevel, options),
      modules: state.modules.map((module) => ({ ...module, content: exportedContent(module.id, module.content, options) })),
    },
    [],
  );
  // A removed item that left its register, such as every removed one once signatures are left out, is held only while something names it.
  letGoOfUnnamed(exported.heldScopes);
  const document = projectDocument(exported.state);
  const wanted = { cascades: keepsCascades(options), agents: options.agents, delegation: options.agents };
  const beside = wanted.cascades || wanted.agents ? (besideOf?.(exported.state) ?? NOTHING_EXPORTED_BESIDE) : NOTHING_EXPORTED_BESIDE;
  const held = Object.fromEntries(BESIDE_KEYS.flatMap((key) => (wanted[key] && keepsSomething(beside[key]) ? [[key, beside[key]]] : [])));
  return serializeCanonical({ ...document, ...held });
}

/** Whether a value kept beside the project holds anything an export should carry. */
function keepsSomething(value: unknown): boolean {
  return value != null && !(isRecord(value) && Object.keys(value).length === 0);
}

/** What an exported file holds: its project, and what it holds beside it, as storage reads nothing of what it means. */
export interface ReadExport {
  state: ProjectState;
  beside: ExportedBeside;
}

/**
 * Read an exported file: the project through the one project reader, and
 * what the file holds beside it, Cascades' record, the agents and
 * Delegation's record, each only when the export held it, and each a JSON
 * object. Throws what is wrong.
 */
export function readExport(value: unknown): ReadExport {
  if (!isRecord(value)) return { state: parseProject(value), beside: NOTHING_EXPORTED_BESIDE };
  const document: Record<string, unknown> = { ...value };
  const beside: { -readonly [Key in keyof ExportedBeside]: ExportedBeside[Key] } = { ...NOTHING_EXPORTED_BESIDE };
  for (const key of BESIDE_KEYS) {
    if (!(key in document)) continue;
    const kept = document[key];
    delete document[key];
    if (!isRecord(kept)) throw new InvalidJsonError(`The project's ${key} must be an object.`);
    beside[key] = kept;
  }
  return { state: parseProject(document), beside };
}
