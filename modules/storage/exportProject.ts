import { createProjectStore, PRODUCT_LEVEL_ID, workflowOf } from "modules";
import { letGoOfUnnamed, type SignatureRecord, type Thread, type Workflow } from "workflow";

import { type ModuleContent, type ProjectState, type RegisterContent, serializeProject, type StageContent } from "./projectState";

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

/**
 * The bytes of an export of a state: the project with the threads and
 * signatures the options leave in, through the one serializer, so two
 * exports with the same options differ only where the project did. It
 * never holds the history or restore points, which are not part of a state.
 */
export function buildExport(state: ProjectState, options: ExportOptions): string {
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
  return serializeProject(exported.state);
}
