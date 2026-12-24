import { exactRecord, InvalidJsonError, isRecord, isTime, readFlag, readText, readTexts } from "lib/json";
import { assertModuleNameAvailable, normalizeModuleName, PRODUCT_LEVEL_ID, workflowOf } from "modules";
import { storeModelOf } from "store";
import { isFieldValue, type ItemHistory, type ItemVersion, type Workflow } from "workflow";

import { PROJECT_SCHEMA_VERSION, type ModuleContent, type ModuleState, type ProjectState } from "./projectState";

function checkTime(value: unknown, label: string): void {
  if (value !== null && !isTime(value)) throw new InvalidJsonError(`${label} must be a time or null.`);
}

function checkEntries(value: unknown, label: string, check: (entry: unknown, entryLabel: string) => void): void {
  if (!isRecord(value)) throw new InvalidJsonError(`${label} must be an object.`);
  for (const [key, entry] of Object.entries(value)) check(entry, `${label} ${key}`);
}

function checkList(value: unknown, label: string, check: (entry: unknown, entryLabel: string) => void): void {
  if (!Array.isArray(value)) throw new InvalidJsonError(`${label} must be a list.`);
  value.forEach((entry, index) => check(entry, `${label} ${index + 1}`));
}

function checkSigner(value: unknown, label: string): void {
  const kind = isRecord(value) ? value.kind : undefined;
  if (kind === "person") {
    exactRecord(value, label, ["kind"]);
    return;
  }
  if (kind === "model") {
    readText(exactRecord(value, label, ["kind", "model"]).model, `${label} model`);
    return;
  }
  throw new InvalidJsonError(`${label} must be the spec owner or a model.`);
}

function checkAuthor(value: unknown, label: string): void {
  if (isRecord(value) && value.kind === "agent") {
    readText(exactRecord(value, label, ["kind", "agentId"]).agentId, `${label} agent id`);
    return;
  }
  checkSigner(value, label);
}

function checkContent(value: unknown, label: string): void {
  if (!isRecord(value) || !Object.values(value).every(isFieldValue)) {
    throw new InvalidJsonError(`${label} must map field names to text, true or false, a list of texts or item ids, a record, a list of records, or null.`);
  }
}

/** Versions already checked: a version read from its piece is one object wherever the project holds it, so it is checked once. */
const checkedVersions = new WeakSet<object>();

function checkVersion(value: unknown, label: string): void {
  if (typeof value === "object" && value !== null && checkedVersions.has(value)) return;
  const version = exactRecord(value, label, ["scope", "content", "references", "dependencies", "removed"]);
  if (version.scope !== null) readText(version.scope, `${label} scope`);
  checkContent(version.content, `${label} content`);
  readTexts(version.references, `${label} references`);
  readTexts(version.dependencies, `${label} dependencies`);
  readFlag(version.removed, `${label} removed`);
  checkedVersions.add(version);
}

/** An item's version as stored, read; throws what is wrong with it. */
export function parseItemVersion(value: unknown, label: string): ItemVersion {
  checkVersion(value, label);
  return value as ItemVersion;
}

/** A signature's shared keys and the ones its kind adds, checked. */
function signatureRecord(value: unknown, label: string, keys: readonly string[]): Record<string, unknown> {
  const signature = exactRecord(value, label, ["signer", "at", "covers", ...keys], ["set"]);
  checkSigner(signature.signer, `${label} signer`);
  checkTime(signature.at, `${label} time`);
  readText(signature.covers, `${label} covers`);
  if (Object.hasOwn(signature, "set")) {
    const set = exactRecord(signature.set, `${label} set`, ["proposal", "agentId"]);
    readText(set.proposal, `${label} set proposal`);
    readText(set.agentId, `${label} set agent id`);
  }
  return signature;
}

function checkItemSignature(value: unknown, label: string): void {
  if (value === null) return;
  const signature = signatureRecord(value, label, ["version", "basis"]);
  checkVersion(signature.version, `${label} version`);
  checkEntries(signature.basis, `${label} basis`, checkVersion);
}

function checkCoverage(value: unknown, label: string): void {
  const coverage = signatureRecord(value, label, ["item", "referencing"]);
  const checkLinked = (entry: unknown, entryLabel: string) => {
    const linked = exactRecord(entry, entryLabel, ["id", "version"]);
    readText(linked.id, `${entryLabel} id`);
    checkVersion(linked.version, `${entryLabel} version`);
  };
  checkLinked(coverage.item, `${label} item`);
  checkList(coverage.referencing, `${label} referencing item`, checkLinked);
}

function checkImpact(value: unknown, label: string): void {
  const impact = signatureRecord(value, label, ["before", "after"]);
  checkVersion(impact.before, `${label} before`);
  checkVersion(impact.after, `${label} after`);
}

/** A version an item's history keeps: the version, when it was made, and each signature given to it. */
function checkKeptVersion(value: unknown, label: string): void {
  const kept = exactRecord(value, label, ["version", "at", "signatures"]);
  checkVersion(kept.version, `${label} version`);
  checkTime(kept.at, `${label} time`);
  checkList(kept.signatures, `${label} signature`, (entry, entryLabel) => {
    const mark = exactRecord(entry, entryLabel, ["signer", "at"]);
    checkSigner(mark.signer, `${entryLabel} signer`);
    checkTime(mark.at, `${entryLabel} time`);
  });
}

/** An item's history kept apart from its item, such as for an item taken out, read; throws what is wrong with it. */
export function parseItemHistory(value: unknown, label: string): ItemHistory {
  const history = exactRecord(value, label, ["addedAt", "versions"]);
  checkTime(history.addedAt, `${label} added time`);
  checkList(history.versions, `${label} kept version`, checkKeptVersion);
  return history as unknown as ItemHistory;
}

function checkItem(workflow: Workflow, register: string, value: unknown, label: string, ids: Set<string>): void {
  const item = exactRecord(value, label, ["id", "kind", "content", "references", "dependencies", "basis", "signature", "removed", "addedAt", "history"]);
  if (typeof item.id !== "string" || item.id.length === 0) throw new InvalidJsonError(`${label} has no id.`);
  if (ids.has(item.id)) throw new InvalidJsonError(`${label} has the id ${item.id}, which another item has.`);
  ids.add(item.id);
  if (!workflow.isKind(item.kind) || workflow.registerOfKind(item.kind) !== register) {
    throw new InvalidJsonError(`${label} has kind ${JSON.stringify(item.kind)}, which ${workflow.register(register).label} does not hold.`);
  }
  checkContent(item.content, `${label} content`);
  readTexts(item.references, `${label} references`);
  readTexts(item.dependencies, `${label} dependencies`);
  checkEntries(item.basis, `${label} basis`, checkVersion);
  checkItemSignature(item.signature, `${label} signature`);
  readFlag(item.removed, `${label} removed`);
  checkTime(item.addedAt, `${label} added time`);
  checkList(item.history, `${label} kept version`, checkKeptVersion);
}

/** The annotations another module keeps with a thread message or a thread, each under its own key, checked as given. */
function checkAnnotations(record: Record<string, unknown>, label: string): void {
  if (Object.hasOwn(record, "annotations") && !isRecord(record.annotations)) {
    throw new InvalidJsonError(`${label} annotations must be an object.`);
  }
}

function checkMessage(value: unknown, label: string): void {
  const message = exactRecord(value, label, ["id", "author", "text", "at"], ["withChanges", "annotations"]);
  readText(message.id, `${label} id`);
  checkAnnotations(message, label);
  checkAuthor(message.author, `${label} author`);
  readText(message.text, `${label} text`);
  checkTime(message.at, `${label} time`);
  if (Object.hasOwn(message, "withChanges") && message.withChanges !== true) {
    throw new InvalidJsonError(`${label} withChanges must be true when present.`);
  }
}

function checkThread(workflow: Workflow, value: unknown, label: string): void {
  const thread = exactRecord(value, label, ["id", "unitId", "register", "removedUnit", "messages", "resolution"], ["annotations"]);
  readText(thread.id, `${label} id`);
  checkAnnotations(thread, label);
  if (thread.unitId !== null) readText(thread.unitId, `${label} unit id`);
  if (!workflow.isRegister(thread.register)) throw new InvalidJsonError(`${label} is in ${JSON.stringify(thread.register)}, which is no register.`);
  if (thread.removedUnit !== null && thread.unitId === null) throw new InvalidJsonError(`${label} is on its register, so it has no removed unit.`);
  if (thread.removedUnit !== null) {
    const removed = exactRecord(thread.removedUnit, `${label} removed unit`, ["name", "text"]);
    readText(removed.name, `${label} removed unit name`);
    readText(removed.text, `${label} removed unit text`);
  }
  if (!Array.isArray(thread.messages) || thread.messages.length === 0) {
    throw new InvalidJsonError(`${label} must have at least one message.`);
  }
  checkList(thread.messages, `${label} message`, checkMessage);
  if (thread.resolution !== null) checkTime(exactRecord(thread.resolution, `${label} resolution`, ["at"]).at, `${label} resolution time`);
}

/**
 * A module's or the product level's content, checked: every register is one
 * its workflow defines, stored as its register kind holds it, every item is
 * of a kind its register holds, and every record has exactly the keys
 * Requireganizer stores. It is returned as given.
 */
function parseContent(workflow: Workflow, value: unknown, label: string): ModuleContent {
  const content = exactRecord(value, label, ["registers", "threads"]);
  if (!isRecord(content.registers)) throw new InvalidJsonError(`${label} registers must be an object.`);
  const ids = new Set<string>();
  for (const [register, entry] of Object.entries(content.registers)) {
    if (!workflow.isRegister(register)) throw new InvalidJsonError(`${label} has a register ${JSON.stringify(register)}, which is no register.`);
    const registerLabel = `${label}, ${workflow.register(register).label}`;
    const stage = workflow.isStage(register);
    const stored = exactRecord(entry, registerLabel, ["items", "completedAt", ...(stage ? ["intake", "coverages", "impacts"] : [])]);
    checkTime(stored.completedAt, `${registerLabel} completion time`);
    checkList(stored.items, `${registerLabel} item`, (item, itemLabel) => checkItem(workflow, register, item, itemLabel, ids));
    if (stage) {
      checkEntries(stored.intake, `${registerLabel} intake of`, checkVersion);
      checkEntries(stored.coverages, `${registerLabel} coverage of`, checkCoverage);
      checkEntries(stored.impacts, `${registerLabel} impact on`, checkImpact);
    }
  }
  checkList(content.threads, `${label} thread`, (thread, threadLabel) => checkThread(workflow, thread, threadLabel));
  if (!storeModelOf(workflow).is(content)) throw new InvalidJsonError(`${label} does not have the shape Requireganizer stores.`);
  return content as unknown as ModuleContent;
}

function parseModule(
  value: unknown,
  index: number,
  modules: readonly ModuleState[],
  known: ModuleContent | null,
): ModuleState {
  const label = `Module ${index + 1}`;
  const stored = exactRecord(value, label, ["id", "name", "archived", "content"]);
  if (typeof stored.id !== "string" || stored.id.length === 0) throw new InvalidJsonError(`${label} has no id.`);
  if (modules.some(({ id }) => id === stored.id)) throw new InvalidJsonError(`${label} has the id ${stored.id}, which another module has.`);
  if (stored.id === PRODUCT_LEVEL_ID) throw new InvalidJsonError(`${label} has the id ${stored.id}, which names the product level.`);
  const name = normalizeModuleName(stored.name);
  if (name !== stored.name) throw new InvalidJsonError(`${label} name “${String(stored.name)}” has spaces Requireganizer would not store.`);
  // The one name-uniqueness rule, so imports and the interface refuse the same names.
  assertModuleNameAvailable(name, modules);
  if (stored.archived !== null) checkTime(exactRecord(stored.archived, `Module “${name}” archived`, ["at"]).at, `Module “${name}” archive time`);
  const content = known ?? parseContent(workflowOf(stored.id), stored.content, `Module “${name}”`);
  return { id: stored.id, name, archived: stored.archived as ModuleState["archived"], content };
}

/** Contents this reader already read, taken as they are: the product level's, and each module's by its place. */
export interface KnownContents {
  productLevel?: ModuleContent | null;
  modules?: readonly (ModuleContent | null)[];
}

/** One module as a state holds it, read on its own, such as from its piece; `known` is its content already read. */
export function parseModuleEntry(value: unknown, known: ModuleContent | null): ModuleState {
  return parseModule(value, 0, [], known);
}

/**
 * The one reader of a stored or exported project. It refuses anything an
 * export could not have written, such as a key Requireganizer does not
 * store or one it stores that is missing, and keeps everything it accepts
 * exactly as given.
 */
export function parseProject(value: unknown, known: KnownContents = {}): ProjectState {
  if (isRecord(value) && value.schemaVersion !== PROJECT_SCHEMA_VERSION) {
    throw new InvalidJsonError(
      `This project uses schema ${JSON.stringify(value.schemaVersion)}. Requireganizer reads schema ${PROJECT_SCHEMA_VERSION} only.`,
    );
  }
  const document = exactRecord(value, "The project", ["schemaVersion", "modulesEnabled", "productLevel", "modules"], ["importId"]);
  if (typeof document.modulesEnabled !== "boolean") throw new InvalidJsonError("The project must say whether modules are enabled.");
  const productLevel = known.productLevel ?? parseContent(workflowOf(PRODUCT_LEVEL_ID), document.productLevel, "The product level");
  if (!Array.isArray(document.modules) || document.modules.length === 0) throw new InvalidJsonError("The project must hold at least one module.");
  const modules: ModuleState[] = [];
  document.modules.forEach((entry, index) => modules.push(parseModule(entry, index, modules, known.modules?.[index] ?? null)));
  if (modules.every(({ archived }) => archived != null)) throw new InvalidJsonError("Every module of the project is archived.");
  return {
    ...(document.importId === undefined ? {} : { importId: readText(document.importId, "The project's importId") }),
    modulesEnabled: document.modulesEnabled,
    productLevel,
    modules,
  };
}
