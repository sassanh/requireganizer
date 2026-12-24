import { InvalidJsonError, isRecord } from "lib/json";
import { createProjectStore, PRODUCT_LEVEL_ID, workflowOf } from "modules";
import { type ItemHistory, letGoOfUnnamed, type SignatureRecord, type Thread, type Workflow } from "workflow";

import { serializeCanonical } from "./canonicalJson";
import { parseProject } from "./parseProject";
import { type ModuleContent, type ModuleState, projectDocument, type ProjectState, type RegisterContent, type StageContent, type StoredItem } from "./projectState";
import { signedThroughout, unsignedSpec } from "./unsignedSpec";

/** What an export holds besides the product level, every module and their items. */
export interface ExportOptions {
  /**
   * The threads it holds, all or only the open ones, each with or without
   * the times of its messages and resolution; or none.
   */
  threads: { which: "all" | "open"; withTimes: boolean } | "none";
  /**
   * The signatures it holds, with or without their times; or none, an
   * export whose import reads every item, coverage and impact as signed,
   * since whether something is signed is no part of the spec itself.
   */
  signatures: "with times" | "without times" | "none";
  /**
   * For an export without signatures, what each item with changes not
   * signed holds: its version now, or the version its last signature
   * covers, an item never signed being left out unless something the export
   * holds names it. An export with signatures holds each item as it is now.
   */
  unsignedChanges: "current" | "last signed";
  /** Each item's history, when it was added and the versions it had, with or without their times; or none. Its signatures are marked as the signatures option holds signatures. */
  history: "with times" | "without times" | "none";
  /** Whether it holds the project's agents, with which threads and modules they have and which versions they wrote. */
  agents: boolean;
}

/** The whole project, as an export holds it unless asked otherwise. */
export const DEFAULT_EXPORT_OPTIONS: ExportOptions = {
  threads: { which: "all", withTimes: true },
  signatures: "with times",
  unsignedChanges: "current",
  history: "with times",
  agents: true,
};

/** An export of the spec alone, as if it had always been as it is: no threads, signatures, history, times or agents. */
export const SPEC_ONLY_EXPORT_OPTIONS: ExportOptions = {
  threads: "none",
  signatures: "none",
  unsignedChanges: "current",
  history: "none",
  agents: false,
};

/** The key an export without signatures says so under, so that its import reads everything as signed. */
const SIGNATURES_LEFT_OUT = "signatures";

/** Whether an export holds every item's history as the project keeps it, and every signature marked in it. */
const keepsWholeHistories = (options: ExportOptions): boolean => options.history === "with times" && options.signatures === "with times";

/** An item's history as the export holds it: with or without its times, its signatures marked as the export holds signatures; or none. */
export function exportedHistory(history: ItemHistory, options: Pick<ExportOptions, "history" | "signatures">): ItemHistory {
  if (options.history === "none") return { addedAt: null, versions: [] };
  const timed = options.history === "with times";
  return {
    addedAt: timed ? history.addedAt : null,
    versions: history.versions.map((kept) => ({
      version: kept.version,
      at: timed ? kept.at : null,
      // A mark keeps its time only where both the history and the signatures keep theirs.
      signatures: options.signatures === "none" ? [] : timed && options.signatures === "with times" ? kept.signatures : kept.signatures.map((mark) => ({ ...mark, at: null })),
    })),
  };
}

/** Whether a value has the shape of an item's history, as another module may keep one with a thread, such as for an item it took out. */
function isItemHistory(value: unknown): value is ItemHistory {
  return isRecord(value) && "addedAt" in value && Array.isArray(value.versions) && Object.keys(value).length === 2;
}

/** A value kept with a thread, each item history in it as the export holds item histories. */
function withExportedHistories(value: unknown, options: ExportOptions): unknown {
  if (isItemHistory(value)) return exportedHistory(value, options);
  if (Array.isArray(value)) return value.map((entry) => withExportedHistories(entry, options));
  return isRecord(value) ? Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, withExportedHistories(entry, options)])) : value;
}

function exportedThreads(threads: readonly Thread[], exportOptions: ExportOptions): Thread[] {
  const options = exportOptions.threads;
  if (options === "none") return [];
  const chosen = options.which === "all" ? threads : threads.filter(({ resolution }) => resolution == null);
  // What another module keeps with a thread may hold an item's history, which goes as every item's does.
  const kept = keepsWholeHistories(exportOptions) ? chosen : chosen.map((thread) => withExportedHistories(thread, exportOptions) as Thread);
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

/** An item as the export holds it: its signature and its history as the options hold them, and, without signatures, its last signed version where the options ask for it. */
function exportedItem(item: StoredItem, options: ExportOptions): StoredItem {
  const history = exportedHistory({ addedAt: item.addedAt, versions: item.history }, options);
  const signed = options.signatures === "none" && options.unsignedChanges === "last signed" ? item.signature?.version : undefined;
  return {
    ...item,
    ...(signed == null ? {} : { content: signed.content, references: [...signed.references], dependencies: [...signed.dependencies], removed: signed.removed }),
    signature: item.signature == null ? null : exportedSignature(item.signature, options.signatures),
    addedAt: history.addedAt,
    history: [...history.versions],
  };
}

/**
 * A register with every signature it records as the export holds it: on its
 * items and, for a stage, on its coverages and on its impacts; and each
 * item's history as the export holds it. Without signatures, an item is
 * unsigned until it is imported, so a removed item has left its register.
 */
function exportedRegister(workflow: Workflow, id: string, register: RegisterContent | StageContent, options: ExportOptions): RegisterContent | StageContent {
  if (options.signatures === "with times" && options.history === "with times") return register;
  const option = options.signatures;
  return {
    ...register,
    items: register.items.map((item) => exportedItem(item, options)),
    ...(option !== "with times" && workflow.storedAsStage<RegisterContent, StageContent>(id, register) ? { coverages: exportedSignatures(register.coverages, option), impacts: exportedSignatures(register.impacts, option) } : {}),
    // An export without signature times holds no time the register became complete either.
    completedAt: option === "with times" ? register.completedAt : null,
  };
}

/** The content of the product level or of a module, by its id, as the export holds it. */
function exportedContent(id: string, content: ModuleContent, options: ExportOptions): ModuleContent {
  return {
    ...content,
    registers: Object.fromEntries(
      Object.entries(content.registers).map(([register, stored]) => [register, exportedRegister(workflowOf(id), register, stored, options)]),
    ),
    threads: exportedThreads(content.threads, options),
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

/** What modules keep beside a project, as an export holds it, for the threads the export holds, telling the times of those threads or none of them. */
export type BesideOfExport = (exported: ProjectState, withThreadTimes: boolean) => ExportedBeside;

/** Whether an export holds threads with their times. */
const keepsThreadTimes = (options: ExportOptions): boolean => options.threads !== "none" && options.threads.withTimes;

/** Whether an export holds the times of anything the options offer to hold with its times. */
const keepsTimes = (options: ExportOptions): boolean => keepsThreadTimes(options) || options.signatures === "with times" || options.history === "with times";

/** Whether a module is archived, as the export holds it: with when it was, unless the export holds no times. */
const exportedArchived = (archived: ModuleState["archived"], options: ExportOptions): ModuleState["archived"] =>
  archived == null || keepsTimes(options) ? archived : { at: null };

/**
 * Whether an export holds the cascades of its threads. Each keeps the times
 * of its writes, notes and Review answers, so an export without thread times
 * holds none; and each cascade's changes are read against signatures, so an
 * export without signatures, whose every change reads as unsigned, holds
 * none either.
 */
function keepsCascades(options: ExportOptions): boolean {
  return keepsThreadTimes(options) && options.signatures !== "none";
}

/** The keys an export holds what it keeps beside the project under, beside the project's own keys. */
const BESIDE_KEYS = ["cascades", "agents", "delegation"] as const satisfies readonly (keyof ExportedBeside)[];

/**
 * The bytes of an export of a state: the project with the threads and
 * signatures the options leave in, and, beside it, what `besideOf` keeps of
 * it, through the one serializer, so two exports with the same options
 * differ only where the project did. It never holds the history or restore
 * points, which are not part of a state, nor the import the state came from,
 * which is the open project's own; the cascades it holds keep each version
 * their changes took an item through, which reading them needs.
 */
export function buildExport(state: ProjectState, options: ExportOptions, besideOf?: BesideOfExport): string {
  const { importId: _importId, ...held } = state;
  const content: ProjectState = {
    ...held,
    productLevel: exportedContent(PRODUCT_LEVEL_ID, state.productLevel, options),
    modules: state.modules.map((module) => ({ ...module, archived: exportedArchived(module.archived, options), content: exportedContent(module.id, module.content, options) })),
  };
  const unsigned = options.signatures === "none";
  const neverSigned = unsigned && options.unsignedChanges === "last signed" ? new Set(allItems(state).flatMap((item) => (item.signature == null ? [item.id] : []))) : new Set<string>();
  const exported = createProjectStore(unsigned ? unsignedSpec(content, neverSigned) : content, []);
  // A removed item that left its register, such as every removed one once signatures are left out, is held only while something names it.
  letGoOfUnnamed(exported.heldScopes);
  const document = { ...projectDocument(exported.state), ...(unsigned ? { [SIGNATURES_LEFT_OUT]: "none" } : {}) };
  const wanted = { cascades: keepsCascades(options), agents: options.agents, delegation: options.agents };
  const beside = wanted.cascades || wanted.agents ? (besideOf?.(exported.state, keepsThreadTimes(options)) ?? NOTHING_EXPORTED_BESIDE) : NOTHING_EXPORTED_BESIDE;
  const heldBeside = Object.fromEntries(BESIDE_KEYS.flatMap((key) => (wanted[key] && keepsSomething(beside[key]) ? [[key, beside[key]]] : [])));
  return serializeCanonical({ ...document, ...heldBeside });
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
  if (!isRecord(value) || !("schemaVersion" in value)) throw new InvalidJsonError("The file is not an export.");
  if ("importId" in value) throw new InvalidJsonError('The project holds "importId", which no export holds.');
  const document: Record<string, unknown> = { ...value };
  let unsigned = false;
  if (SIGNATURES_LEFT_OUT in document) {
    if (document[SIGNATURES_LEFT_OUT] !== "none") throw new InvalidJsonError(`The project's ${SIGNATURES_LEFT_OUT} must be "none" when present.`);
    delete document[SIGNATURES_LEFT_OUT];
    unsigned = true;
  }
  const beside: { -readonly [Key in keyof ExportedBeside]: ExportedBeside[Key] } = { ...NOTHING_EXPORTED_BESIDE };
  for (const key of BESIDE_KEYS) {
    if (!(key in document)) continue;
    const kept = document[key];
    delete document[key];
    if (!isRecord(kept)) throw new InvalidJsonError(`The project's ${key} must be an object.`);
    beside[key] = kept;
  }
  const state = parseProject(document);
  // An export without signatures holds the agreed spec, so its import reads it signed throughout.
  return { state: unsigned ? signedThroughout(state) : state, beside };
}

/** Every item a state stores, in every module and the product level. */
function allItems(state: ProjectState): StoredItem[] {
  return [state.productLevel, ...state.modules.map(({ content }) => content)].flatMap((content) => Object.values(content.registers).flatMap(({ items }) => items));
}
