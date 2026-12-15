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
}

/** The whole project, as an export holds it unless asked otherwise. */
export const DEFAULT_EXPORT_OPTIONS: ExportOptions = {
  threads: { which: "all", withTimes: true },
  signatures: "with times",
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
 * export holds: Cascades' record of the cascades of its threads, which the
 * project cannot be rebuilt into, as a JSON object; null for none.
 */
export interface ExportedBeside {
  cascades: Readonly<Record<string, unknown>> | null;
}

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

/** The key an export holds Cascades' record under, beside the project's own keys. */
const CASCADES_KEY = "cascades";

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
  const cascades = keepsCascades(options) ? (besideOf?.(exported.state).cascades ?? null) : null;
  return serializeCanonical(cascades == null || Object.keys(cascades).length === 0 ? document : { ...document, [CASCADES_KEY]: cascades });
}

/** What an exported file holds: its project, and what it holds beside it, as storage reads nothing of what it means. */
export interface ReadExport {
  state: ProjectState;
  beside: ExportedBeside;
}

/**
 * Read an exported file: the project through the one project reader, and
 * Cascades' record beside it, which an export holds only when some thread
 * has a cascade, and which must be a JSON object. Throws what is wrong.
 */
export function readExport(value: unknown): ReadExport {
  if (!isRecord(value) || !(CASCADES_KEY in value)) return { state: parseProject(value), beside: { cascades: null } };
  const { [CASCADES_KEY]: cascades, ...document } = value;
  if (!isRecord(cascades)) throw new InvalidJsonError("The project's cascades must be an object.");
  return { state: parseProject(document), beside: { cascades } };
}
