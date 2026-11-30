import { getSnapshot, getType } from "mobx-state-tree";

import type { AgentToolDescription } from "agents/interface";
import type { AgentId } from "agents/record";
import type { CallingAgent } from "agents/registry";
import type { ChangeKind } from "history";
import { UserFacingError } from "lib/errors";
import { isRecord } from "lib/json";
import type { Store } from "store";
import { uuid } from "utilities";
import {
  addedByChange,
  authorLabel,
  type ChangeOutcome,
  chosenItems,
  coverageUnitId,
  type FieldDefinition,
  impactUnitId,
  type ItemChange,
  type ItemContent,
  type ItemVersion,
  LINK_REASON_LABELS,
  mapItemsFields,
  mentionMarkup,
  mentionsIn,
  NOT_APPROVED_REASON_LABELS,
  parseUnitId,
  REMOVED_ITEM,
  removalRevision,
  replaceMentions,
  revisionOf,
  signerLabel,
  REGISTER_PROGRESS_LABELS,
  type Thread,
  type ThreadAnswer,
  type ThreadMessage,
  waitsForSpecOwner,
} from "workflow";

import { type Choice, choicesOf, type Finding, findingsOf, type NotedUnit, notedUnitId, proposalOf, type ProposedUnit, replyAgent, replyAnnotation, threadAsks } from "../annotations";
import type { Desk } from "../desk";
import type { ReplyChange } from "../record";
import { asksForProposal, type HeldThread, PROPOSAL_RULE } from "../waiting";
import { replyRulesText } from "./replyRules";

type RecordContent = ItemContent;

/** A unit an agent points the spec owner to: of the open module, or of another by its name. */
export interface PointedUnit {
  module: string | null;
  register: string;
  unitId: string;
}

/** Another module of the project than the one a call works on, by its name. */
export interface OtherModule {
  id: string;
  name: string;
  /** Its model, to read. */
  store: Store;
  /** Change it without showing it to the spec owner; `run` changes a copy that then takes its place. */
  change<Result>(run: (store: Store) => Result): Result;
}

/**
 * What an agent works on: the module the person has open, named while the
 * project has modules, every other module by its name, and how to add one;
 * and the threads waiting for an agent. Nothing here moves the spec owner's
 * page.
 */
export interface WorkScope {
  moduleName?: string;
  /** Another module, by its name; throws for a name no module has. */
  otherModule?: (name: string) => OtherModule;
  /** Add a module, leaving the spec owner's page where it is. */
  addModule?: (name: string) => void;
  /** Point the spec owner to a set of units with one text, offered as one and browsed one by one. */
  pointOut?: (units: readonly PointedUnit[], text: string) => void;
  /**
   * The threads waiting for an agent and the agents that have them, the
   * module the call works on as they name it, and how an agent is labelled.
   * Without them no thread is any agent's.
   */
  desk?: Desk;
  moduleId?: string;
  labelOf?: (agentId: AgentId) => string;
  /** What other modules give agents through this interface. */
  additions?: readonly AgentInterfaceAddition[];
}

/**
 * A read tool another module gives agents. It works on the module a call
 * names, or the open one, as get_items does; `moduleName` is that module's
 * name, null while the project has no modules or the product level is open.
 */
export interface AgentReadTool {
  description: AgentToolDescription;
  run(store: Store, args: Record<string, unknown>, moduleName: string | null): string;
}

/** What another module gives agents through this interface: more on each item get_items gives, and read tools of its own. */
export interface AgentInterfaceAddition {
  /** More on an item get_items gives, under `key`; `of` gives null for nothing. */
  itemDetails?: { key: string; of(store: Store, itemId: string, moduleName: string | null): unknown };
  readTools?: readonly AgentReadTool[];
}

type Arguments = Record<string, unknown>;

interface AgentTool {
  description: AgentToolDescription;
  /** Takes `module`, to work on another module than the open one; its schema gets the property. */
  inModule?: boolean;
  /**
   * The argument naming, by its id, the assignment of a thread to the
   * calling agent that this call is about. The call then works on that
   * thread's module, whatever the module the spec owner has open or the call
   * names.
   */
  assigned?: { argument: string };
  /** The kind of change a call makes, as its step names it; null for a tool that only reads. */
  makes: ChangeKind | null;
  run(store: Store, args: Arguments, scope: WorkScope, agent: CallingAgent | null, assigned: HeldThread | null): string;
}

function stringArgument(args: Arguments, name: string): string {
  const value = args[name];
  if (typeof value !== "string") throw new UserFacingError(`${name} must be a string.`);
  return value;
}

function optionalStrings(args: Record<string, unknown>, name: string, label: string): string[] | undefined {
  const value = args[name];
  if (value == null) return undefined;
  if (!Array.isArray(value) || !value.every((entry) => typeof entry === "string")) {
    throw new UserFacingError(`${label}: ${name} must be a list of codes.`);
  }
  return value as string[];
}

function registerNamed(store: Store, name: unknown): string {
  if (!store.workflow.isRegister(name)) {
    throw new UserFacingError(`There is no register ${JSON.stringify(name)}. The registers are ${store.workflow.registerIds.join(", ")}.`);
  }
  return name;
}

/** Refuse a write whose codes come from a read before the codes moved. */
function requireCodesVersion(store: Store, args: Arguments): void {
  const given = stringArgument(args, "codesVersion");
  if (given !== store.codesVersion) {
    throw new UserFacingError(
      `The codes moved since codesVersion ${given}; it is ${store.codesVersion} now. Read get_items again and name the items by the new codes.`,
    );
  }
}

/** How a linked item is named to the agent: by code in this module, or as "Module name/CODE" in another. */
function linkName(store: Store, id: string): string {
  return store.itemNameOf(id) ?? `a removed item (${id})`;
}

/** A version as an agent reads it: its text and marks as the page shows them, its fields with chosen items by code, and its links by code. */
function versionView(store: Store, kind: string | null, version: ItemVersion): Record<string, unknown> {
  const fields = kind == null
    ? version.content
    : mapItemsFields(store.workflow.kind(kind).fields, version.content, (value, field) => {
        const codes = chosenItems(value).map((id) => linkName(store, id));
        return field.single ? (codes[0] ?? null) : codes;
      });
  const marks = kind == null ? [] : store.marksOf(kind, version.content);
  return {
    ...(kind == null ? {} : { text: store.shownText(kind, version.content) }),
    ...(marks.length === 0 ? {} : { marks }),
    fields,
    references: version.references.map((id) => linkName(store, id)),
    dependencies: version.dependencies.map((id) => linkName(store, id)),
  };
}

/** One item as an agent works with it: its code, state, fields and links by code, and what changed since it was signed. */
function itemView(store: Store, id: string): Record<string, unknown> {
  const state = store.itemState(id)!;
  const now = versionView(store, state.itemKind, state.version);
  const signed = state.signature == null ? null : versionView(store, state.itemKind, state.signature.version);
  const sinceSigned: Record<string, unknown> = {};
  if (signed != null && !state.signatureCounts) {
    for (const key of ["text", "fields", "references", "dependencies"] as const) {
      if (JSON.stringify(signed[key]) !== JSON.stringify(now[key])) sinceSigned[key] = signed[key];
    }
  }
  const dependents = store.dependentsOutOfDate(id);
  return {
    code: state.code,
    id,
    kind: state.itemKind,
    ...(state.phase === "active" ? {} : { removal: state.phase === "removed" ? "removed, waiting for impacts" : "proposed" }),
    approved: state.approved,
    ...(state.approved ? {} : { notApprovedBecause: state.reasons.map((reason) => NOT_APPROVED_REASON_LABELS[reason]) }),
    ...now,
    ...(state.outOfDateCauses.length === 0
      ? {}
      : {
          outOfDateBecause: state.outOfDateCauses.map((cause) => ({
            item: linkName(store, cause.id),
            reasons: cause.reasons.map((reason) => LINK_REASON_LABELS[reason]),
          })),
        }),
    ...(dependents.length === 0
      ? {}
      : { makesOutOfDate: dependents.map(({ module, code }) => (module == null ? code : `${module}/${code}`)) }),
    ...(state.signature == null
      ? { signature: "never signed" }
      : { signedBy: signerLabel(state.signature.signer), ...(state.signature.set == null ? {} : { signedInSetProposedBy: state.signature.set.agent }), signatureCounts: state.signatureCounts }),
    ...(Object.keys(sinceSigned).length === 0 ? {} : { sinceSigned }),
    ...(state.openThread == null ? {} : { openThreadId: state.openThread.id }),
  };
}

/**
 * The unit a thread is on. A removed unit keeps the code it had then, which
 * another item may hold now, so it is named as removed, with what it said,
 * by which a reply names it.
 */
function threadUnit(store: Store, thread: Thread): Record<string, unknown> {
  if (thread.unitId == null) return { on: "the register itself" };
  return thread.removedUnit == null
    ? { unit: store.unitLabel(thread.unitId) }
    : { unit: `${thread.removedUnit.name} (removed)`, unitRemoved: true, removedUnitText: thread.removedUnit.text };
}

/**
 * A message's text as an agent reads it: each marked mention by its item's
 * code now and its id, as a reply writes it again, or as a removed item once
 * its item no longer exists.
 */
function messageText(store: Store, text: string): string {
  return replaceMentions(text, ({ itemId }) => mentionMarkup(store.itemNameOf(itemId) ?? REMOVED_ITEM, itemId));
}

/** How the calling agent reads threads: whom each waits for and who wrote each message; each thread read is noted. */
interface ThreadReading {
  status(thread: Thread): string;
  author(message: ThreadMessage): string;
  read(thread: Thread): void;
}

/** The holder of a noted unit: the module whose store holds it, the one a call works on or another; null once it is gone. */
function holderOf(store: Store, scope: WorkScope, noted: Pick<NotedUnit, "itemId" | "unit">): Store | null {
  if (noted.unit == null || store.locate(noted.itemId) != null) return store;
  const linked = store.linkedModules.find((other) => other.lookup.locateItem(noted.itemId) != null);
  return linked == null ? null : (scope.otherModule?.(linked.name).store ?? null);
}

/** What a noted unit is now, as its note records it: an item's revision, or what a signature on a coverage or an impact covers; null once it is gone. */
function revisionNow(store: Store, scope: WorkScope, noted: Pick<NotedUnit, "itemId" | "unit">): string | null {
  if (noted.unit == null) {
    const version = store.findLinked(noted.itemId)?.version;
    return version == null ? null : revisionOf(version);
  }
  return holderOf(store, scope, noted)?.signingCovers(notedUnitId(noted)) ?? null;
}

/** How an agent reads the unit a note is on: an item by its code now, or as removed, with the stage of a coverage or an impact, and whether it changed since the note was given. */
function notedView(store: Store, scope: WorkScope, noted: NotedUnit): Record<string, unknown> {
  const now = revisionNow(store, scope, noted);
  return {
    item: store.itemNameOf(noted.itemId) ?? REMOVED_ITEM,
    ...(noted.unit == null ? {} : { unit: noted.unit.kind, stage: noted.unit.stage }),
    ...(now != null && now !== noted.revision ? { changedSince: true } : {}),
  };
}

/** A reply's findings as an agent reads them: those that share a rule and how it is broken, as one finding naming each of their units. */
function findingsView(store: Store, scope: WorkScope, findings: readonly Finding[]): Record<string, unknown>[] {
  const groups = new Map<string, { rule: string; how: string; units: Record<string, unknown>[] }>();
  for (const finding of findings) {
    const key = JSON.stringify([finding.rule, finding.how]);
    const group = groups.get(key) ?? { rule: finding.rule, how: finding.how, units: [] };
    group.units.push(notedView(store, scope, finding));
    groups.set(key, group);
  }
  return [...groups.values()];
}

function choiceView(store: Store, scope: WorkScope, choice: Choice): Record<string, unknown> {
  return { ...notedView(store, scope, choice), choice: choice.choice };
}

/** A unit of a proposal as an agent reads it, by its item's code and, for a coverage or an impact, its stage. */
function proposedView(store: Store, { unitId }: ProposedUnit): Record<string, unknown> {
  const address = parseUnitId(unitId);
  return { item: store.itemNameOf(address.itemId) ?? REMOVED_ITEM, ...(address.kind === "item" ? {} : { unit: address.kind, stage: address.stage }) };
}

function threadView(store: Store, scope: WorkScope, thread: Thread, reading: ThreadReading): Record<string, unknown> {
  reading.read(thread);
  return {
    threadId: thread.id,
    ...threadUnit(store, thread),
    register: thread.register,
    ...(thread.unitId == null && threadAsks(thread) !== "message"
      ? { asks: asksForProposal(store, thread) ? `review the register, with a proposal. ${PROPOSAL_RULE}` : `${threadAsks(thread)} the register` }
      : {}),
    status: reading.status(thread),
    messages: thread.messages.map((message) => {
      const findings = findingsOf(message);
      const choices = choicesOf(message);
      const proposal = proposalOf(message);
      return {
        from: reading.author(message),
        at: message.at,
        text: messageText(store, message.text),
        ...(message.withChanges ? { withChanges: message.withChanges } : {}),
        ...(findings.length === 0 ? {} : { findings: findingsView(store, scope, findings) }),
        ...(choices.length === 0 ? {} : { choices: choices.map((choice) => choiceView(store, scope, choice)) }),
        ...(proposal == null ? {} : { proposal: proposal.map((unit) => proposedView(store, unit)) }),
      };
    }),
  };
}

/** A thread with the item it is on, as get_items gives it, or that its unit is gone. */
function threadWithUnit(store: Store, scope: WorkScope, thread: Thread, reading: ThreadReading): Record<string, unknown> {
  const address = thread.unitId == null ? null : parseUnitId(thread.unitId);
  const isItem = address?.kind === "item" && store.itemState(address.itemId) != null;
  return {
    ...threadView(store, scope, thread, reading),
    ...(isItem ? { item: itemView(store, address.itemId) } : {}),
  };
}

function coverageAndImpactViews(store: Store, register: string): Record<string, unknown> {
  const coverages = store.coverageStates(register).map((coverage) => ({
    unit: store.unitLabel(coverage.unitId),
    approved: coverage.approved,
    ...(coverage.approved ? {} : { notApprovedBecause: coverage.reasons.map((reason) => NOT_APPROVED_REASON_LABELS[reason]) }),
    referencedBy: coverage.referencing.map((id) => store.codeOf(id)),
    ...(coverage.openThread == null ? {} : { openThreadId: coverage.openThread.id }),
  }));
  const impacts = store.impactStates(register).map((impact) => {
    const kind = store.locate(impact.itemId)?.item.kind ?? null;
    return {
      unit: store.unitLabel(impact.unitId),
      approved: impact.approved,
      ...(impact.approved ? {} : { notApprovedBecause: impact.reasons.map((reason) => NOT_APPROVED_REASON_LABELS[reason]) }),
      before: versionView(store, kind, impact.before),
      after: impact.after == null ? "removed" : versionView(store, kind, impact.after),
      ...(impact.openThread == null ? {} : { openThreadId: impact.openThread.id }),
    };
  });
  return { coverages, impacts };
}

/** The item a code names in this module or, written "Module name/CODE", in another. */
/** The ids a write gives the items it adds, by the place of each add change among its changes, counting from 1. */
type AddedIds = ReadonlyMap<number, string>;

/** An item an agent names by its code, by "Module name/CODE", or as "change:N" for the item its write's add change N adds. */
function resolveLink(store: Store, name: string, allowOtherModules: boolean, label: string, added: AddedIds = new Map()): string {
  const byChange = /^change:(\d+)$/.exec(name.trim());
  if (byChange != null) {
    const id = added.get(Number(byChange[1]));
    if (id == null) throw new UserFacingError(`${label}: ${name} adds no item. Give "change:N", N being the place of an add change among the changes, counting from 1.`);
    return id;
  }
  const named = store.itemOfName(name, allowOtherModules);
  if ("problem" in named) throw new UserFacingError(`${label}: ${named.problem}`);
  return named.id;
}

/** The fields an agent wrote, with the codes its items fields choose, at any depth, resolved to ids; the model checks the rest. */
function parseFields(store: Store, kind: string, value: unknown, label: string, added: AddedIds): ItemContent | undefined {
  if (value == null) return undefined;
  if (!isRecord(value)) throw new UserFacingError(`${label}: fields must be an object mapping field names to values.`);
  return mapItemsFields(store.workflow.kind(kind).fields, value as RecordContent, (written, field) => {
    if (written == null) return [];
    const productLevelToo = field.productLevelToo === true;
    if (field.single && typeof written === "string") return [resolveLink(store, written, productLevelToo, label, added)];
    if (!Array.isArray(written) || !written.every((code) => typeof code === "string")) {
      throw new UserFacingError(`${label}: ${field.name} must be ${field.single ? "one code" : "a list of codes"} of a ${store.workflow.kind(field.of).label.toLowerCase()}.`);
    }
    return (written as string[]).map((code) => resolveLink(store, code, productLevelToo, label, added));
  });
}

/**
 * The changes an agent asked for, with every code resolved against the
 * module as it is now, and every "change:N" to the id the write gives the
 * item its add change N adds.
 */
function parseChanges(store: Store, value: unknown): ItemChange[] {
  if (!Array.isArray(value)) throw new UserFacingError("changes must be a list.");
  const added: AddedIds = new Map(value.flatMap((entry, index): [number, string][] => (isRecord(entry) && entry.action === "add" ? [[index + 1, uuid()]] : [])));
  const problems: string[] = [];
  const changes = value.flatMap((entry, index): ItemChange[] => {
    const label = `Change ${index + 1}`;
    try {
      if (!isRecord(entry)) throw new UserFacingError(`${label} must be an object.`);
      const references = optionalStrings(entry, "references", label)?.map((name) => resolveLink(store, name, false, label, added));
      const dependencies = optionalStrings(entry, "dependencies", label)?.map((name) => resolveLink(store, name, true, label, added));
      switch (entry.action) {
        case "add": {
          const register = registerNamed(store, entry.register);
          const kinds = store.workflow.register(register).kinds;
          const kind = entry.kind ?? (kinds.length === 1 ? kinds[0]!.kind : undefined);
          if (typeof kind !== "string") {
            throw new UserFacingError(`${label}: name the kind, one of ${kinds.map(({ kind: name }) => name).join(", ")}.`);
          }
          if (!store.workflow.isKind(kind)) throw new UserFacingError(`${label}: there is no kind ${kind}.`);
          return [{ type: "add", id: added.get(index + 1)!, register, kind, content: parseFields(store, kind, entry.fields, label, added) ?? {}, references: references ?? [], dependencies: dependencies ?? [] }];
        }
        case "change": {
          const item = resolveLink(store, stringArgument(entry, "item"), false, label);
          const content = parseFields(store, store.locate(item)!.item.kind, entry.fields, label, added);
          return [{ type: "change", item, content, references, dependencies }];
        }
        case "remove":
          return [{ type: "remove", item: resolveLink(store, stringArgument(entry, "item"), false, label) }];
        default:
          throw new UserFacingError(`${label}: action must be add, change or remove.`);
      }
    } catch (error) {
      problems.push(error instanceof Error ? error.message : String(error));
      return [];
    }
  });
  if (problems.length > 0) throw new UserFacingError(problems.join("\n"));
  return changes;
}

/**
 * A reply as an agent sends it. The store checks its marked mentions, as it
 * checks every message; what is the agent interface's alone is checked here:
 * a reply with a marked mention of an existing item names the codesVersion
 * its codes come from, and, when those codes moved since, a refusal says so.
 */
function parseReply(store: Store, threadId: string, text: string, codesVersion: unknown, changes: readonly ItemChange[]): ThreadAnswer {
  if (mentionsIn(text).length > 0 && typeof codesVersion !== "string") {
    throw new UserFacingError("A reply with a marked mention needs the codesVersion of the get_items or get_workflow_state read its codes come from.");
  }
  const problems = store.mentionProblems(text, changes);
  if (problems.length === 0) return { threadId, text };
  if (mentionsIn(text).length > 0 && codesVersion !== store.codesVersion) {
    problems.push(`The codes moved since codesVersion ${codesVersion}; it is ${store.codesVersion} now. Read get_items again and write each mention with the item's code and id from that read.`);
  }
  throw new UserFacingError(problems.join("\n"));
}

/** What a reply gives besides its text: its findings, the choices it names and the proposal it gives, if any. */
interface SentNotes {
  findings: Finding[];
  choices: Choice[];
  proposal: ProposedUnit[] | null;
}

/** An answer as an agent sends it with a write, with what it gives besides its text. */
type SentAnswer = ThreadAnswer & SentNotes;

function parseAnswers(store: Store, scope: WorkScope, value: unknown, codesVersion: unknown, changes: readonly ItemChange[]): SentAnswer[] {
  if (value == null) return [];
  if (
    !Array.isArray(value) ||
    !value.every((entry) => isRecord(entry) && typeof entry.threadId === "string" && typeof entry.reply === "string")
  ) {
    throw new UserFacingError("answers must be a list of { threadId, reply, findings, choices, proposal }.");
  }
  return value.map((entry: { threadId: string; reply: string; findings?: unknown; choices?: unknown; proposal?: unknown }) => {
    const answer = parseReply(store, entry.threadId, entry.reply, codesVersion, changes);
    return { ...answer, ...parseNotes(store, scope, entry, `The reply to thread ${entry.threadId}`) };
  });
}

/** A noted unit an agent names: an item by its code, or "Module name/CODE", or its coverage or impact with the stage that holds it. Throws what is wrong. */
function parseNotedUnit(store: Store, scope: WorkScope, entry: Record<string, unknown>, named: string): { noted: Omit<NotedUnit, "revision">; holder: Store; kind: string | null; register: string } {
  if (typeof entry.item !== "string" || entry.item.trim().length === 0) throw new UserFacingError(`${named} names no item. Give its code, or "Module name/CODE" for another module's.`);
  const unit = entry.unit ?? "item";
  if (unit !== "item" && unit !== "coverage" && unit !== "impact") throw new UserFacingError(`${named}: unit must be item, coverage or impact.`);
  const found = store.itemOfName(entry.item.trim(), true);
  const linked = "id" in found ? store.findLinked(found.id) : null;
  if (!("id" in found) || linked == null) throw new UserFacingError(`${named}: ${"problem" in found ? found.problem : `${entry.item} names no item.`}`);
  if (unit === "item") return { noted: { itemId: found.id }, holder: store, kind: linked.kind, register: store.workflow.registerOfKind(linked.kind) };
  const stage = entry.stage;
  if (typeof stage !== "string" || !store.workflow.isStage(stage)) throw new UserFacingError(`${named}: give the stage that holds the ${unit}.`);
  const noted = { itemId: found.id, unit: { kind: unit, stage } } as const;
  const holder = holderOf(store, scope, noted);
  if (holder?.unitState(notedUnitId(noted)) == null) throw new UserFacingError(`${named}: ${entry.item} has no ${unit} in ${store.workflow.register(stage).label}.`);
  return { noted, holder, kind: null, register: stage };
}

/** What a noted unit is now, as a note records it. */
function revisionOfNoted(holder: Store, noted: Omit<NotedUnit, "revision">): string {
  if (noted.unit == null) return revisionOf(holder.findLinked(noted.itemId)!.version);
  return holder.signingCovers(notedUnitId(noted))!;
}

/**
 * What a reply gives besides its text: findings, each naming a unit of any
 * module, a published rule that applies to it and how the unit breaks it;
 * choices, each naming a unit and what the choice is; and a proposal, the
 * units of the thread's register proposed for signing in one act. Throws every
 * problem at once, so the call changes nothing.
 */
function parseNotes(store: Store, scope: WorkScope, value: { findings?: unknown; choices?: unknown; proposal?: unknown }, label: string): SentNotes {
  const problems: string[] = [];
  const each = <Entry,>(list: unknown, name: string, shape: string, parse: (entry: Record<string, unknown>, named: string) => Entry): Entry[] => {
    if (list == null) return [];
    if (!Array.isArray(list)) {
      problems.push(`${label}: ${name} must be a list of ${shape}.`);
      return [];
    }
    return list.flatMap((entry, index): Entry[] => {
      const named = `${label}, ${name.replace(/s$/, "")} ${index + 1}`;
      try {
        if (!isRecord(entry)) throw new UserFacingError(`${named} must be an object, ${shape}.`);
        return [parse(entry, named)];
      } catch (error) {
        problems.push(error instanceof Error ? error.message : String(error));
        return [];
      }
    });
  };
  // A finding names one rule and how it is broken, and every unit that breaks it that way; each unit keeps a finding of its own.
  const findings = each(value.findings, "findings", "{ units: [{ item, unit, stage }], rule, how }", (entry, named): Finding[] => {
    if (!Array.isArray(entry.units) || entry.units.length === 0) throw new UserFacingError(`${named} names no unit. Give units, each { item, unit, stage }.`);
    const rule = typeof entry.rule === "string" ? entry.rule.trim() : "";
    const how = typeof entry.how === "string" ? entry.how.trim() : "";
    if (how.length === 0) throw new UserFacingError(`${named}: say how its units break the rule.`);
    return entry.units.map((unitEntry, index): Finding => {
      const unitNamed = `${named}, unit ${index + 1}`;
      if (!isRecord(unitEntry)) throw new UserFacingError(`${unitNamed} must be an object, { item, unit, stage }.`);
      const { noted, holder, kind, register } = parseNotedUnit(store, scope, unitEntry, unitNamed);
      const rules =
        kind != null
          ? [store.workflow.publishedRules(kind)]
          : store.workflow.register(register).kinds.map(({ kind: stageKind }) => store.workflow.publishedRules(stageKind));
      if (!rules.some((published) => [...published.rules, ...published.shared].includes(rule))) {
        const whose = kind != null ? store.workflow.kind(kind).plural.toLowerCase() : `the items of ${store.workflow.register(register).label}`;
        throw new UserFacingError(`${unitNamed}: ${rule.length === 0 ? "the finding names no rule" : `“${rule}” is not a published rule of ${whose}`}. Give the rule exactly as get_register_rules publishes it, among the kind's rules or the shared rules.`);
      }
      return { ...noted, revision: revisionOfNoted(holder, noted), rule, how };
    });
  }).flat();
  const choices = each(value.choices, "choices", "{ item, unit, stage, choice }", (entry, named): Choice => {
    const { noted, holder } = parseNotedUnit(store, scope, entry, named);
    const choice = typeof entry.choice === "string" ? entry.choice.trim() : "";
    if (choice.length === 0) throw new UserFacingError(`${named}: say what the choice is.`);
    return { ...noted, revision: revisionOfNoted(holder, noted), choice };
  });
  const proposal =
    value.proposal == null
      ? null
      : each(value.proposal, "proposal", "{ item, unit, stage }", (entry, named): ProposedUnit => {
          const { noted, holder } = parseNotedUnit(store, scope, entry, named);
          if (holder !== store) throw new UserFacingError(`${named}: a proposal holds only units of the thread's module.`);
          const unitId = notedUnitId(noted);
          return { unitId, covers: store.signingCovers(unitId)! };
        });
  if (problems.length > 0) throw new UserFacingError(problems.join("\n"));
  return { findings, choices, proposal };
}

/** What a reply gives, each note and proposed unit marked when the agent giving it has taken part in its unit now, as it gives it. */
function markOwnWork(store: Store, scope: WorkScope, agentId: AgentId, notes: SentNotes): SentNotes {
  const desk = deskOf(scope)?.desk;
  if (desk == null) return notes;
  const own = (noted: Pick<NotedUnit, "itemId" | "unit">) => {
    const holder = holderOf(store, scope, noted);
    return holder != null && desk.tookPartIn(agentId, holder, notedUnitId(noted)) ? { ownWork: true as const } : {};
  };
  return {
    findings: notes.findings.map((finding) => ({ ...finding, ...own(finding) })),
    choices: notes.choices.map((choice) => ({ ...choice, ...own(choice) })),
    proposal: notes.proposal?.map((unit) => ({ ...unit, ...(desk.tookPartIn(agentId, store, unit.unitId) ? { ownWork: true as const } : {}) })) ?? null,
  };
}

/**
 * The units a reply's own changes touch: each item they change or remove,
 * and each coverage or impact a signature on which would cover such an
 * item, in the module the changes are made in.
 */
function touchedBy(store: Store, changes: readonly ItemChange[]): Set<string> {
  const items = new Set(changes.flatMap((change) => (change.type === "add" ? [] : [change.item])));
  const touched = new Set(items);
  if (items.size === 0) return touched;
  for (const register of store.workflow.registerIds) {
    for (const unit of store.registerUnits(register)) {
      if (unit.kind === "item") continue;
      const state = store.unitState(unit.unitId);
      if (state == null || state.kind === "item") continue;
      if (items.has(state.itemId) || (state.kind === "coverage" && state.referencing.some((id) => items.has(id)))) touched.add(unit.unitId);
    }
  }
  return touched;
}

/**
 * Check what a reply gives besides its text against the thread it answers
 * and the units its own changes touch: a proposal and choices only in a
 * thread asking for a proposal, which a reply always answers with one; no
 * note on what the reply's changes touch; each proposed unit signable in a
 * set, of the thread's register, with no finding or choice; each choice on such
 * a unit; and each such unit left out with a finding or a choice.
 */
function notesProblems(store: Store, thread: Thread, notes: SentNotes, touched: ReadonlySet<string>): string[] {
  const problems: string[] = [];
  const label = (unitId: string) => store.unitLabel(unitId);
  const asks = asksForProposal(store, thread);
  if (!asks && (notes.proposal != null || notes.choices.length > 0)) problems.push(`Thread ${thread.id} asks for no proposal, so its reply gives no proposal and no choices.`);
  if (asks && notes.proposal == null) problems.push(`Thread ${thread.id} asks for a review with a proposal: give proposal, an empty list if every unit is left out. ${PROPOSAL_RULE}`);
  const noted = new Set([...notes.findings, ...notes.choices].map(notedUnitId));
  for (const unitId of [...notes.findings, ...notes.choices].map(notedUnitId)) {
    if (touched.has(unitId)) problems.push(`${label(unitId)} is changed by this reply's own changes, so the reply gives no finding or choice on it.`);
  }
  for (const choice of notes.choices) {
    const unitId = notedUnitId(choice);
    if (store.unitState(unitId)?.register !== thread.register || !store.signableInSet(unitId)) problems.push(`${label(unitId)} is not a unit of this register that can be signed in a set, so no choice is named on it.`);
  }
  const proposed = new Set<string>();
  for (const { unitId } of notes.proposal ?? []) {
    proposed.add(unitId);
    if (store.unitState(unitId)?.register !== thread.register) problems.push(`${label(unitId)} is not of the register the thread is on, so it is not proposed.`);
    else if (!store.signableInSet(unitId)) problems.push(`${label(unitId)} is not signable in a set, so it is not proposed.`);
    if (noted.has(unitId)) problems.push(`${label(unitId)} has a finding or a choice in this reply, so it is left out of the proposal.`);
    if (touched.has(unitId)) problems.push(`${label(unitId)} is changed by this reply's own changes, so it is not proposed.`);
  }
  if (asks && notes.proposal != null) {
    const missing = store.registerUnits(thread.register).filter(({ unitId }) => store.signableInSet(unitId) && !proposed.has(unitId) && !noted.has(unitId) && !touched.has(unitId));
    if (missing.length > 0) {
      problems.push(`Each signable unit of the register left out of the proposal needs a finding or a choice: ${missing.map(({ unitId }) => label(unitId)).join(", ")}.`);
    }
  }
  return problems;
}

const NOTED_UNIT_PROPERTIES = {
  item: { type: "string", description: "The item's code, or \"Module name/CODE\" for an item of another module, from get_items." },
  unit: { type: "string", enum: ["item", "coverage", "impact"], description: "The item itself, the default, or its coverage or impact in stage." },
  stage: { type: "string", description: "For a coverage or an impact: the stage that holds it." },
};

const FINDINGS_PROPERTY = {
  type: "array",
  description:
    "Only from the agent the thread is assigned to: what the reply finds wrong, each finding naming one published rule, how it is broken, and every unit of any module that breaks it that way, so that units broken the same way share one finding. The rule applies to each unit: for an item, a rule of its kind; for a coverage or an impact, a rule of the kind of its stage's items. The spec owner sees the findings counted with the reply, and each on its unit while the unit is unchanged. A finding that names no unit, no such rule, or not how its units break it, or that is on a unit the reply's own changes touch, refuses the whole call and changes nothing.",
  items: {
    type: "object",
    properties: {
      units: { type: "array", minItems: 1, items: { type: "object", properties: NOTED_UNIT_PROPERTIES, required: ["item"], additionalProperties: false }, description: "Every unit that breaks the rule this way." },
      rule: { type: "string", minLength: 1, description: "The rule they break, exactly as get_register_rules publishes it among a kind's rules or the shared rules." },
      how: { type: "string", minLength: 1, description: "How they break the rule." },
    },
    required: ["units", "rule", "how"],
    additionalProperties: false,
  },
};

const CHOICES_PROPERTY = {
  type: "array",
  description: `Only in a reply to a thread asking for a proposal: for each unit of the register that can be signed in a set and that you leave out because it makes a choice the items it rests on leave open to more than one reasonable answer, that choice. The spec owner sees it on the unit while the unit is unchanged. ${PROPOSAL_RULE}`,
  items: {
    type: "object",
    properties: { ...NOTED_UNIT_PROPERTIES, choice: { type: "string", minLength: 1, description: "The choice the unit makes, which is the spec owner's to decide." } },
    required: ["item", "choice"],
    additionalProperties: false,
  },
};

const PROPOSAL_PROPERTY = {
  type: "array",
  description: `Required in a reply to a thread asking for a proposal, and refused in any other: the units of the thread's register, each signable and of what its register lets be signed in a set, that the spec owner can sign in one act as you reviewed them; an empty list when you leave every unit out. Every such unit you leave out needs a finding or a choice, unless this reply's own changes touch it. ${PROPOSAL_RULE}`,
  items: { type: "object", properties: NOTED_UNIT_PROPERTIES, required: ["item"], additionalProperties: false },
};

/** The longest text a pointer may give with what it names. */
const POINTER_TEXT_LIMIT = 80;

/** What a pointer names, before the write it comes with runs: a unit by its code, or an item the write adds by its change. */
type PointerTarget =
  | { kind: "unit"; unit: PointedUnit; name: string }
  | { kind: "change"; change: number };

interface Pointer {
  targets: PointerTarget[];
  text: string;
}

const POINTER_PROPERTY = {
  type: "object",
  description: `A set of items, coverages and impacts, of this module or others, to point the spec owner to, with one text saying why the set needs them. The spec owner is offered a way to go to each in turn; nothing moves their focus. Name each by item, the item's code or "Module name/CODE" from get_items, with unit and stage for its coverage or impact; or, for an item this write adds, by change instead of item. A member that names nothing, or a change that adds no item, or a text missing or longer than ${POINTER_TEXT_LIMIT} characters, refuses the whole call and changes nothing.`,
  properties: {
    units: {
      type: "array",
      minItems: 1,
      items: {
        type: "object",
        properties: {
          item: { type: "string", description: "The item's code, or \"Module name/CODE\" for an item of another module." },
          unit: { type: "string", enum: ["item", "coverage", "impact"], description: "The item itself, the default, or its coverage or impact in stage." },
          stage: { type: "string", description: "For a coverage or an impact: the stage that holds it." },
          change: { type: "integer", minimum: 1, description: "For an item this write adds, in place of item: the place of its add change among the changes, counting from 1." },
        },
        additionalProperties: false,
      },
    },
    text: { type: "string", description: `Why the set needs the spec owner, at most ${POINTER_TEXT_LIMIT} characters, such as "Answers your question".` },
  },
  required: ["units", "text"],
  additionalProperties: false,
};

/** One member of a pointer's set, checked against the module as it is before the write and the changes it sends. */
function parsePointerTarget(store: Store, scope: WorkScope, value: unknown, changes: readonly ItemChange[], label: string): PointerTarget {
  if (!isRecord(value)) throw new UserFacingError(`${label} must be an object naming an item, coverage or impact.`);
  const unit = value.unit ?? "item";
  if (unit !== "item" && unit !== "coverage" && unit !== "impact") throw new UserFacingError(`${label}: unit must be item, coverage or impact.`);
  if (value.change != null) {
    if (value.item != null) throw new UserFacingError(`${label} names an item by item or by change, not both.`);
    if (unit !== "item") throw new UserFacingError(`${label}: change names the item it adds; name a coverage or an impact by item and stage.`);
    const change = value.change;
    if (typeof change !== "number" || !Number.isInteger(change) || changes[change - 1]?.type !== "add") {
      throw new UserFacingError(`${label}: change ${String(change)} adds no item. Give the place of an add change among the changes, counting from 1.`);
    }
    return { kind: "change", change };
  }
  if (typeof value.item !== "string") throw new UserFacingError(`${label} names nothing. Give item, the code of what to point to, or change.`);
  const name = value.item;
  const nothing = () =>
    new UserFacingError(`${label}: ${name}${unit === "item" ? "" : ` ${unit}`} names no item, coverage or impact. Name one as get_items gives it, or "Module name/CODE" for another module's.`);
  const named = store.itemOfName(name, true);
  if ("problem" in named) throw nothing();
  const own = store.locate(named.id);
  const linked = own == null ? store.linkedModules.find((other) => other.lookup.locateItem(named.id) != null) : undefined;
  const moduleName = own == null ? (linked?.name ?? null) : null;
  const itemRegister = own?.register ?? linked?.lookup.locateItem(named.id)?.register;
  if (itemRegister == null) throw nothing();
  if (unit === "item") return { kind: "unit", unit: { module: moduleName, register: itemRegister, unitId: named.id }, name };
  const stage = value.stage;
  if (typeof stage !== "string" || !store.workflow.isStage(stage)) throw nothing();
  const unitId = unit === "coverage" ? coverageUnitId(stage, named.id) : impactUnitId(stage, named.id);
  const holder = moduleName == null ? store : scope.otherModule?.(moduleName).store;
  if (holder?.unitState(unitId) == null) throw nothing();
  return { kind: "unit", unit: { module: moduleName, register: stage, unitId }, name };
}

/**
 * The pointer an agent sent, checked against the module as it is before
 * the write and the changes it sends; null when it sent none. Throws what
 * is wrong with it, so the call changes nothing.
 */
function parsePointer(store: Store, scope: WorkScope, value: unknown, changes: readonly ItemChange[]): Pointer | null {
  if (value == null) return null;
  if (!isRecord(value)) throw new UserFacingError("pointTo must be an object with the units to point to and a text.");
  const text = typeof value.text === "string" ? value.text.trim() : "";
  if (text.length === 0) throw new UserFacingError(`pointTo gives no text. Say in at most ${POINTER_TEXT_LIMIT} characters why the set needs the spec owner.`);
  if (text.length > POINTER_TEXT_LIMIT) {
    throw new UserFacingError(`pointTo's text is ${text.length} characters long. Shorten it to at most ${POINTER_TEXT_LIMIT}.`);
  }
  if (!Array.isArray(value.units) || value.units.length === 0) throw new UserFacingError("pointTo names nothing. Give units, the items, coverages and impacts to point to.");
  const problems: string[] = [];
  const targets = value.units.flatMap((entry, index): PointerTarget[] => {
    try {
      return [parsePointerTarget(store, scope, entry, changes, `pointTo unit ${index + 1}`)];
    } catch (error) {
      problems.push(error instanceof Error ? error.message : String(error));
      return [];
    }
  });
  if (problems.length > 0) throw new UserFacingError(problems.join("\n"));
  return { targets, text };
}

/** Point the spec owner to what a pointer names, once its write ran; the line the reply says it with. */
function pointOut(store: Store, scope: WorkScope, pointer: Pointer, changes: readonly ItemChange[], added: readonly string[]): string {
  const resolved = pointer.targets.map((target): { unit: PointedUnit; name: string } => {
    if (target.kind === "unit") return target;
    const itemId = addedByChange(changes, added, target.change)!;
    return { unit: { module: null, register: store.locate(itemId)!.register, unitId: itemId }, name: store.codeOf(itemId)! };
  });
  // A unit of the module the call works on is named by that module, which need not be the one shown.
  scope.pointOut?.(resolved.map(({ unit }) => ({ ...unit, module: unit.module ?? scope.moduleName ?? null })), pointer.text);
  return `The spec owner is offered a way to go to ${resolved.map(({ name }) => name).join(", ")}.`;
}

/** Every item's code, by id, as a write names them before it runs. */
function codesNow(store: Store): Map<string, string> {
  const codes = new Map<string, string>();
  for (const register of store.workflow.registerIds) {
    for (const { id } of store.itemsOf(register)) {
      const code = store.codeOf(id);
      if (code != null) codes.set(id, code);
    }
  }
  return codes;
}

/**
 * What a write did, each item named by the code the write named it by, with
 * its code after the write where that moved; an added item by its new code.
 */
function outcomeLines(store: Store, outcome: ChangeOutcome, codesBefore: ReadonlyMap<string, string>): string[] {
  const nameOf = (id: string) => {
    const before = codesBefore.get(id);
    const after = store.codeOf(id);
    if (before == null) return after ?? id;
    return after == null || after === before ? before : `${before} (now ${after})`;
  };
  const named = (ids: string[]) => ids.map(nameOf).join(", ");
  return [
    ...(outcome.added.length === 0 ? [] : [`Added: ${named(outcome.added)}.`]),
    ...(outcome.changed.length === 0 ? [] : [`Changed: ${named(outcome.changed)}.`]),
    ...(outcome.removalWithdrawn.length === 0 ? [] : [`Removal withdrawn: ${named(outcome.removalWithdrawn)}.`]),
    ...(outcome.proposedForRemoval.length === 0 ? [] : [`Proposed for removal, waiting for the spec owner's signature: ${named(outcome.proposedForRemoval)}.`]),
    ...(outcome.deleted.length === 0 ? [] : [`Removed at once, never signed: ${named(outcome.deleted)}.`]),
    ...(outcome.unchanged.length === 0 ? [] : [`Left as they were, since nothing in them changed: ${named(outcome.unchanged)}.`]),
  ];
}

const REGISTER_PROPERTY = { type: "string", description: "A register id, as get_workflow_state lists them." };

/** The desk and the module a call works on, as the desk names it; null while the project has no desk. */
function deskOf(scope: WorkScope): { desk: Desk; moduleId: string } | null {
  return scope.desk == null || scope.moduleId == null ? null : { desk: scope.desk, moduleId: scope.moduleId };
}

/** The wait of a thread of the module a call works on; null when the thread does not wait for an agent. */
function waitOf(scope: WorkScope, thread: Thread): ReturnType<Desk["waitingIn"]> {
  const found = deskOf(scope);
  return found == null ? null : found.desk.waitingIn(found.moduleId, thread.id);
}

/** The wait of a thread assigned to the calling agent; null when the thread is not assigned to it. */
function heldByCaller(scope: WorkScope, agent: CallingAgent | null, thread: Thread): HeldThread | null {
  const waiting = waitOf(scope, thread);
  return waiting?.holder != null && agent != null && waiting.holder.agentId === agent.id ? (waiting as HeldThread) : null;
}

/** How the calling agent reads threads: whom each waits for, who wrote each message, and that it read each. */
function readingOf(scope: WorkScope, agent: CallingAgent | null): ThreadReading {
  const found = deskOf(scope);
  return {
    status: (thread) => {
      if (thread.resolution != null) return "resolved";
      const waiting = waitOf(scope, thread);
      if (waiting == null) return waitsForSpecOwner(thread) ? "waiting for the spec owner" : "open; no agent is to answer it";
      if (waiting.holder == null) return "waiting for the spec owner to assign it to an agent";
      return agent != null && waiting.holder.agentId === agent.id ? "waiting for you" : "assigned to another agent";
    },
    author: (message: ThreadMessage) => {
      if (message.author.kind === "person") return "spec owner";
      const agentId = replyAgent(message);
      return (agentId == null ? null : scope.labelOf?.(agentId)) ?? authorLabel(message.author);
    },
    read: (thread) => {
      if (found != null && agent != null) found.desk.noteRead(agent.id, found.moduleId, thread.id);
    },
  };
}

/** The threads assigned to the calling agent in the module a call works on. */
function assignedToCaller(store: Store, scope: WorkScope, agent: CallingAgent | null): { thread: Thread; waiting: HeldThread }[] {
  const found = deskOf(scope);
  if (found == null || agent == null) return [];
  return found.desk
    .held()
    .filter((waiting) => waiting.moduleId === found.moduleId && waiting.holder.agentId === agent.id)
    .flatMap((waiting) => {
      const thread = store.threads.find(({ id }) => id === waiting.thread.id);
      return thread == null ? [] : [{ thread, waiting }];
    });
}

/** The thread a tool call names by the id of its assignment to the calling agent; null when the tool or the call names none. */
function assignedNamedBy(tool: AgentTool, args: Arguments, scope: WorkScope, agent: CallingAgent | null): HeldThread | null {
  const named = tool.assigned;
  if (named == null) return null;
  const value = args[named.argument];
  if (value == null) return null;
  if (typeof value !== "string") throw new UserFacingError(`${named.argument} must be the id given with a thread assigned to you.`);
  if (scope.desk == null || agent == null) throw new UserFacingError("No thread is assigned to any agent in this project.");
  return scope.desk.requireAssigned(agent.id, value);
}

/** The registers a write would close: open before it and closed after, tried on a copy of the module. */
function registersClosedBy(store: Store, changes: readonly ItemChange[]): string[] {
  const trial = getType(store).create(getSnapshot(store)) as Store;
  trial.setLinkedModules(store.linkedModules);
  trial.writeItemsUnchecked([...changes]);
  return store.workflow.registerIds.filter((register) => !store.isClosed(register) && trial.isClosed(register));
}

/** The register each change changes. */
function registersChangedBy(store: Store, changes: readonly ItemChange[]): string[] {
  return [...new Set(changes.flatMap((change) => {
    const register = change.type === "add" ? change.register : store.locate(change.item)?.register;
    return register == null ? [] : [register];
  }))];
}

/** Each item a write is about to change or remove, with its kind and version now. */
function versionsBefore(store: Store, changes: readonly ItemChange[]): Map<string, { kind: string; version: ItemVersion }> {
  return new Map(changes.flatMap((change) => {
    if (change.type === "add") return [];
    const located = store.findLinked(change.item);
    const kind = store.locate(change.item)?.item.kind;
    return located == null || kind == null ? [] : [[change.item, { kind, version: located.version }] as const];
  }));
}

/** The item changes a write made, each item with its version before and after. */
function changesMade(store: Store, outcome: ChangeOutcome, before: ReadonlyMap<string, { kind: string; version: ItemVersion }>): ReplyChange[] {
  const now = (itemId: string) => store.findLinked(itemId)?.version ?? null;
  return [
    ...outcome.added.map((itemId) => ({ itemId, kind: store.locate(itemId)?.item.kind ?? "", before: null, after: now(itemId) })),
    ...[...outcome.changed, ...outcome.removalWithdrawn].map((itemId) => ({ itemId, kind: before.get(itemId)?.kind ?? "", before: before.get(itemId)?.version ?? null, after: now(itemId) })),
    ...[...outcome.proposedForRemoval, ...outcome.deleted].map((itemId) => ({ itemId, kind: before.get(itemId)?.kind ?? "", before: before.get(itemId)?.version ?? null, after: null })),
  ];
}

const workflowStateTool: AgentTool = {
  makes: null,
  description: {
    name: "get_workflow_state",
    description:
      "Get a module's workflow state: the one the spec owner has open, or the one module names. It says whether every register is complete, and for each register its kind (stage, or another kind of register, which is never closed), for a stage whether it is open (every stage it builds on is complete, so it can be written, signed and discussed) or closed, its progress (empty, in progress, complete), how many of its items, coverages and impacts are approved out of how many, what in it is signable, whether its items, and whether its coverages and impacts, can be signed in a set (signedInSet), and its open threads. Its open threads include those on the register itself. threadsAssignedToYou lists the threads of the module you read that the spec owner assigned to you, each with the id of its assignment, which you pass back, its thread and what it asks: an answer to the spec owner's message, or the update or a review of the thread's register. Items are named by the codes of codesVersion. Pass module to read another module's state.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  inModule: true,
  run: (store, _args, scope, agent) => {
    const mine = assignedToCaller(store, scope, agent);
    const reading = readingOf(scope, agent);
    const registers = store.workflow.registerIds.map((register) => {
      const summary = store.registerSummary(register);
      const definition = store.workflow.register(register);
      return {
        register,
        label: definition.label,
        ...(definition.kind === "stage" ? { kind: "stage", buildsOn: definition.buildsOn, state: summary.open === true ? "open" : "closed" } : { kind: definition.kind.name }),
        progress: REGISTER_PROGRESS_LABELS[summary.progress],
        approved: `${summary.approved} of ${summary.total}`,
        signable: summary.signable,
        signedInSet: definition.signedInSet,
        openThreads: store.threadsOfRegister(register).filter(({ resolution }) => resolution == null).map((thread) => threadView(store, scope, thread, reading)),
      };
    });
    return JSON.stringify({
      ...(scope.moduleName == null ? {} : { module: scope.moduleName }),
      otherModules: store.linkedModules.filter(({ level }) => level !== "product").map(({ name }) => name),
      codesVersion: store.codesVersion,
      complete: store.isComplete,
      registers,
      threadsAssignedToYou: mine.map(({ thread, waiting }) => ({
        id: waiting.holder.assignmentId,
        asks:
          waiting.kind === "message"
            ? "an answer to the spec owner's message"
            : waiting.kind === "update"
              ? "the update of the register"
              : asksForProposal(store, thread)
                ? `a review of the register, with a proposal: answer with findings, choices and proposal. ${PROPOSAL_RULE}`
                : "a review of the register",
        threadId: thread.id,
        ...threadUnit(store, thread),
        register: thread.register,
      })),
    });
  },
};

/** A field as get_register_rules describes it, a record's fields within it. */
function fieldView(field: FieldDefinition): Record<string, unknown> {
  return {
    name: field.name,
    type: field.type,
    required: field.required,
    description: field.description,
    ...(field.type === "choice" ? { options: field.options } : {}),
    ...(field.type === "text" && field.prefix != null ? { shownAfter: field.prefix } : {}),
    ...(field.type === "items" ? { chooses: field.of, ...(field.single ? { single: true } : {}) } : {}),
    ...(field.type === "records" ? { entry: field.entry } : {}),
    ...(field.type === "record" || field.type === "records" ? { fields: field.fields.map(fieldView) } : {}),
  };
}

const registerRulesTool: AgentTool = {
  makes: null,
  description: {
    name: "get_register_rules",
    description:
      "Read the published rules of each kind of item one register holds, the same the spec owner reads and signs against, and the shared rules every kind follows. For each kind: the question its items answer, which decides what belongs in an item of it; its own rules; its code and fields; the kinds of the stages it builds on whose coverage its items give; what it must reference: for each entry, at least one item of any of its kinds, and with when only an item whose field holds that option, such as a requirement whose type is constraint; the kinds it never references; the single items it counts as referencing or depending on without listing them; an example of its fields where the shape is not plain; and examples: one item of the kind, then items of other kinds, or wrong items of the same kind, that could pass for one, each with why it is not. Each field has a type: text; choice, one of its options; flag, true or false; texts, a list of texts; items, a list of codes of the kind it chooses, or one code, never a list, when single, which count as the item's references when that kind is in a stage this stage builds on, or as its dependencies when it is in this register or in a register whose items this register's items may depend on, and are never listed again in references or dependencies; record, an object of its own fields, or null for none; records, a list of such objects, one per entry. A field with shownAfter holds only what follows those words. A refused write names the field by its place, such as \"AT-01, Then step 2: Comparison\". Read them before writing a register.",
    inputSchema: { type: "object", properties: { register: REGISTER_PROPERTY }, required: ["register"], additionalProperties: false },
  },
  run: (store, args) => {
    const register = store.workflow.register(registerNamed(store, args.register));
    return JSON.stringify({
      register: register.id,
      label: register.label,
      ...(register.kind === "stage" ? { buildsOn: register.buildsOn } : {}),
      kinds: register.kinds.map((kind) => {
        const stageKind = store.workflow.stageKind(kind.kind);
        const published = store.workflow.publishedRules(kind.kind);
        return {
          kind: kind.kind,
          label: kind.label,
          question: published.question,
          rules: published.rules,
          code: kind.code,
          ...(kind.single ? { single: true } : {}),
          fields: kind.fields.map(fieldView),
          ...(stageKind?.covers == null ? {} : { covers: stageKind.covers }),
          ...(stageKind?.mustReference == null
            ? {}
            : { mustReference: stageKind.mustReference.map((rule) => ({ atLeastOneOf: rule.kinds, ...(rule.when == null ? {} : { when: rule.when }) })) }),
          ...(stageKind?.mayNotReference == null ? {} : { neverReferences: stageKind.mayNotReference }),
          ...(stageKind?.referencesSingle == null ? {} : { countsAsReferencing: stageKind.referencesSingle }),
          ...(kind.dependsOnSingle == null ? {} : { countsAsDependingOn: kind.dependsOnSingle }),
          ...(kind.example == null ? {} : { exampleFields: kind.example }),
          examples: {
            item: published.examples.good,
            couldPassForOne: published.examples.traps.map(({ kind: trapKind, text, why }) => ({ kind: trapKind, text, why })),
          },
        };
      }),
      sharedRules: store.workflow.sharedRules(register.id),
    });
  },
};

/** What other modules give with an item get_items gives, each under its own key. */
function itemDetails(store: Store, scope: WorkScope, itemId: string): Record<string, unknown> {
  return Object.fromEntries(
    (scope.additions ?? []).flatMap(({ itemDetails: details }) => {
      const given = details?.of(store, itemId, scope.moduleName ?? null);
      return details == null || given == null ? [] : [[details.key, given]];
    }),
  );
}

const itemsTool: AgentTool = {
  makes: null,
  description: {
    name: "get_items",
    description:
      "List one register's items in the order the page shows them, with the codesVersion a write naming them by code sends back: each with its code and id, kind, whether it is approved and if not why, its text as the spec owner reads it, its fields (an items field as codes), its references and dependencies by code (another module's as \"Module name/CODE\"), what makes it out of date, which items it makes out of date, who signed it, what its last signature covered where that differs from it now (sinceSigned), and its open thread. Read without items to also get the register's coverages and impacts. Pass items, as codes or ids, to read only those. Pass module to read a register of another module without opening it, such as to mention one of its items: the codes are then that module's, written \"Module name/CODE\" from the open module, and the codesVersion is that module's.",
    inputSchema: {
      type: "object",
      properties: {
        register: REGISTER_PROPERTY,
        items: { type: "array", items: { type: "string" }, description: "Codes or ids of the items to read; all of the register's items when left out." },
      },
      required: ["register"],
      additionalProperties: false,
    },
  },
  inModule: true,
  run: (store, args, scope) => {
    const register = registerNamed(store, args.register);
    const all = store.itemsOf(register).map(({ id }) => id);
    const wanted = optionalStrings(args, "items", "get_items");
    const chosen = wanted == null
      ? all
      : wanted.map((name) => {
          const id = store.itemNamed(name);
          if (id == null || !all.includes(id)) throw new UserFacingError(`${store.registerLabel(register)} has no item ${name}.`);
          return id;
        });
    return JSON.stringify({
      register,
      codesVersion: store.codesVersion,
      items: chosen.map((id) => ({ ...itemView(store, id), ...itemDetails(store, scope, id) })),
      ...(wanted == null ? coverageAndImpactViews(store, register) : {}),
    });
  },
};

const threadTool: AgentTool = {
  inModule: true,
  makes: null,
  description: {
    name: "get_thread",
    description:
      "Read one thread, open or resolved: whom it waits for; what it is on, a unit or the register itself, and for a thread opened by asking for its register to be updated or reviewed, what it asks; every message, with who wrote it, when, and the findings it gives, each with its item, the rule and how, and whether the item changed since; for an item, the item as get_items gives it; for a removed unit, what it said when it was removed (removedUnitText), by which a reply names it. A marked mention in a message reads [CODE](item:ID), by the item's code now, or as [removed item](item:ID) once its item is gone; any other code in a message is plain text. A channel event about a thread assigned to you names the thread.",
    inputSchema: {
      type: "object",
      properties: { threadId: { type: "string", description: "The thread to read." } },
      required: ["threadId"],
      additionalProperties: false,
    },
  },
  run: (store, args, scope, agent) => {
    const threadId = stringArgument(args, "threadId");
    const thread = store.threads.find(({ id }) => id === threadId);
    if (thread == null) throw new UserFacingError(`There is no thread ${threadId}.`);
    return JSON.stringify(threadWithUnit(store, scope, thread, readingOf(scope, agent)));
  },
};

const threadsTool: AgentTool = {
  inModule: true,
  makes: null,
  description: {
    name: "get_threads",
    description:
      "Read every thread of the module, open and resolved, with all their messages and their findings and, for an item, the item as get_items gives it, oldest first; pass a register to read only its threads, including those on the register itself and those whose unit was removed. Messages read as in get_thread.",
    inputSchema: { type: "object", properties: { register: REGISTER_PROPERTY }, additionalProperties: false },
  },
  run: (store, args, scope, agent) => {
    const threads = args.register == null ? store.threads : store.threadsOfRegister(registerNamed(store, args.register));
    const reading = readingOf(scope, agent);
    return JSON.stringify(threads.map((thread) => threadWithUnit(store, scope, thread, reading)));
  },
};

const ANSWERS_PROPERTY = {
  type: "array",
  description:
    `The open threads assigned to you that these changes answer, each with a reply telling the spec owner what changed, and the findings, choices and proposal it gives. get_workflow_state lists them. Your reply ends your assignment to the thread. A thread in a stage these changes close is answered once that stage is open again. The codes of marked mentions are those of the codesVersion you send, before this write. ${replyRulesText()}`,
  items: {
    type: "object",
    properties: { threadId: { type: "string" }, reply: { type: "string", minLength: 1 }, findings: FINDINGS_PROPERTY, choices: CHOICES_PROPERTY, proposal: PROPOSAL_PROPERTY },
    required: ["threadId", "reply"],
    additionalProperties: false,
  },
};

const writeTool: AgentTool = {
  inModule: true,
  makes: "write of items",
  description: {
    name: "write_items",
    description:
      "Write, change and remove items of any registers that are not closed stages, all or none, following the published rules of each kind of item, from get_register_rules. Name items by the codes of the codesVersion you send. An item missing a required field, referencing none of a kind it must reference, or breaking a rule of its kind (such as a name another item already has, a value of the wrong type, or an operation a step does not offer), is refused with each problem; the rules are checked once all the changes are applied, so their order does not matter. One write never changes a stage together with a stage that builds on it: change the earlier stage, and the later one once the earlier is complete again. Name an item this write adds, wherever a code goes, as \"change:N\", N being the place of its add change among the changes, counting from 1, so one write can add items that name each other. An added or changed item rests on the current versions of what it references and depends on; an item changed to exactly what it was stays as it was. Removing a signed item proposes its removal, which the spec owner signs; an item never signed is removed at once. Changing an item proposed for removal withdraws the removal, even when the change leaves it exactly as it was. A reference links to an item of a stage this stage builds on; a dependency links to an item the kind of its register lets it depend on, as get_register_rules publishes in the shared rules, one of another module written as \"Module name/CODE\". The reply names each item by the code you named it by, with its new code where that moved, and an added item by its new code. Pass answers to reply, with findings, to the threads assigned to you that these changes answer, and pointTo to point the spec owner to a set of items, coverages and impacts that need them. Only the spec owner signs and resolves threads.",
    inputSchema: {
      type: "object",
      properties: {
        codesVersion: { type: "string", description: "The codesVersion of the get_items or get_workflow_state read the codes come from." },
        changes: {
          type: "array",
          items: {
            type: "object",
            properties: {
              action: { type: "string", enum: ["add", "change", "remove"] },
              register: { type: "string", description: "For add: the register id." },
              kind: { type: "string", description: "For add: the kind of item, when the register holds several." },
              item: { type: "string", description: "For change and remove: the item's code." },
              fields: {
                type: "object",
                description: "For add and change: the item's fields by name, as get_register_rules lists them: a text or choice field as text, a flag as true or false, a texts field as a list of texts, an items field as a list of codes, or one code when single, each code or \"change:N\" for an item this write adds, a record field as an object of its fields, a records field as a list of such objects, items fields within them as codes too; such as a user story's {\"targetUsers\": [\"USR-01\"], \"outcome\": \"…\", \"reason\": \"…\", \"priority\": \"P1\"}. get_register_rules gives an example of the fields of an operation and of an abstract test. null empties an optional field. A change replaces only the fields it names, a records field as a whole.",
              },
              references: { type: "array", items: { type: "string" }, description: "Codes of the items it references, besides those its items fields choose, or \"change:N\" for an item this write adds; a change replaces them all." },
              dependencies: { type: "array", items: { type: "string" }, description: "Codes of the items it depends on, or \"change:N\" for an item this write adds; a change replaces them all." },
            },
            required: ["action"],
            additionalProperties: false,
          },
        },
        answers: ANSWERS_PROPERTY,
        pointTo: POINTER_PROPERTY,
      },
      required: ["codesVersion", "changes"],
      additionalProperties: false,
    },
  },
  run: (store, args, scope, agent) => {
    requireCodesVersion(store, args);
    const changes = parseChanges(store, args.changes);
    const answers = parseAnswers(store, scope, args.answers, args.codesVersion, changes);
    const touched = touchedBy(store, changes);
    const notesProblemsFound = answers.flatMap((answer) => {
      const thread = store.threads.find(({ id }) => id === answer.threadId);
      return thread == null ? [] : notesProblems(store, thread, answer, touched);
    });
    if (notesProblemsFound.length > 0) throw new UserFacingError(notesProblemsFound.join("\n"));
    const pointer = parsePointer(store, scope, args.pointTo, changes);
    const found = deskOf(scope);
    if (found != null && agent != null) {
      const registers = registersChangedBy(store, changes);
      const othersHold = found.desk.held().some((waiting) => waiting.moduleId === found.moduleId && waiting.holder.agentId !== agent.id);
      const problems = found.desk.writeProblems(
        agent.id,
        { moduleId: found.moduleId, registers, closes: othersHold && changes.length > 0 ? registersClosedBy(store, changes) : [], answers: answers.map(({ threadId }) => threadId) },
        scope.labelOf ?? ((agentId) => agentId),
      );
      if (problems.length > 0) throw new UserFacingError(problems.join("\n"));
    } else if (answers.length > 0) {
      throw new UserFacingError("No thread is assigned to any agent in this project, so no write answers a thread. Add a message with reply_to_thread instead.");
    }
    const versionBefore = store.codesVersion;
    const codesBefore = codesNow(store);
    const before = versionsBefore(store, changes);
    const replies = answers.map(({ findings, choices, proposal, ...answer }) => ({ ...answer, annotations: replyAnnotation({ agentId: agent!.id, ...markOwnWork(store, scope, agent!.id, { findings, choices, proposal }) }) }));
    const outcome = store.writeItems(changes, replies.length === 0 ? null : { answers: replies, author: { kind: "agent", name: agent!.label } });
    if (found != null && agent != null) {
      found.desk.noteWritten(
        agent.id,
        [
          ...[...outcome.added, ...outcome.changed, ...outcome.removalWithdrawn].flatMap((itemId) => {
            const version = store.findLinked(itemId)?.version;
            return version == null ? [] : [{ itemId, revision: revisionOf(version) }];
          }),
          // A proposed removal is written as the removal of the version it removes.
          ...outcome.proposedForRemoval.flatMap((itemId) => {
            const version = store.findLinked(itemId)?.version;
            return version == null ? [] : [{ itemId, revision: removalRevision(version) }];
          }),
        ],
      );
      const made = changesMade(store, outcome, before);
      for (const { threadId } of answers) {
        const reply = store.threads.find(({ id }) => id === threadId)?.messages.at(-1);
        if (reply != null) found.desk.noteReplyChanges(reply.id, made);
        // Each thread answered is one assigned to this agent, as the desk checked.
        found.desk.answered(found.moduleId, threadId);
      }
    }
    const lines = [
      ...outcomeLines(store, outcome, codesBefore),
      ...(answers.length > 0
        ? [`Replied to ${answers.length === 1 ? "one thread, answering it" : `${answers.length} threads, answering them`}; your assignment to ${answers.length === 1 ? "it" : "them"} ended, and the spec owner reads the replies and resolves the threads.`]
        : []),
      ...(pointer == null ? [] : [pointOut(store, scope, pointer, changes, outcome.added)]),
      "The spec owner signs these in Requireganizer; get_workflow_state shows what is signable.",
    ];
    if (store.codesVersion !== versionBefore) lines.push(`Codes may have moved (codesVersion ${store.codesVersion}): read get_items again before naming items.`);
    return lines.join("\n");
  },
};

const reorderTool: AgentTool = {
  inModule: true,
  makes: "write of items",
  description: {
    name: "reorder_items",
    description:
      "Put the items of one register that is not a closed stage in the order the page shows them, all or none. Name every item the register holds, by code, once each, in the order you want, including one proposed for removal or waiting for impacts; get_items lists them. Reordering changes no item's fields, references, dependencies, version or signature, and needs no signature. Codes are positions, so a moved item may get another code: the reply names each item whose code changed. A reorder changes codesVersion; read get_items again before naming items or relying on their order.",
    inputSchema: {
      type: "object",
      properties: {
        codesVersion: { type: "string", description: "The codesVersion of the get_items or get_workflow_state read the codes come from." },
        register: REGISTER_PROPERTY,
        order: {
          type: "array",
          items: { type: "string" },
          description: "Every code of the register's items, once each, in the order the page should show them.",
        },
      },
      required: ["codesVersion", "register", "order"],
      additionalProperties: false,
    },
  },
  run: (store, args, scope, agent) => {
    requireCodesVersion(store, args);
    const register = registerNamed(store, args.register);
    const found = deskOf(scope);
    if (found != null && agent != null) {
      const problems = found.desk.writeProblems(agent.id, { moduleId: found.moduleId, registers: [register], closes: [], answers: [] }, scope.labelOf ?? ((agentId) => agentId));
      if (problems.length > 0) throw new UserFacingError(problems.join("\n"));
    }
    const codes = optionalStrings(args, "order", "reorder_items");
    if (codes == null) throw new UserFacingError("order must be a list of codes.");
    const itemIds = codes.map((code) => {
      const id = store.itemNamed(code);
      if (id == null) throw new UserFacingError(`${store.registerLabel(register)} has no item ${code}.`);
      return id;
    });
    const outcome = store.reorderItems(register, itemIds);
    const label = store.registerLabel(register);
    if (!outcome.reordered) return `${label} is already in that order.`;
    const moved = outcome.recoded.length === 0
      ? "No codes moved."
      : `Codes moved: ${outcome.recoded.map(({ before, after }) => `${before} → ${after}`).join(", ")}.`;
    return `Reordered ${label}. ${moved} codesVersion is now ${store.codesVersion}; read get_items again before naming items or relying on their order.`;
  },
};

const replyTool: AgentTool = {
  inModule: true,
  makes: "thread message",
  description: {
    name: "reply_to_thread",
    description:
      `Add a message to an open thread of a register that is not a closed stage, on a unit or on the register itself, without changing items, such as to ask what the spec owner means, to say why the unit should stay as it is, or to answer a thread asking to review a register with findings and, where it asks for one, choices and a proposal. A message of the agent the thread is assigned to answers it, which ends the assignment; any other agent's leaves it waiting with the agent it is assigned to, who is told of it, and may give no findings. To answer with changes, use write_items with answers. Pass pointTo to point the spec owner to a set of items, coverages and impacts that need them. Only the spec owner resolves a thread. ${replyRulesText()}`,
    inputSchema: {
      type: "object",
      properties: {
        threadId: { type: "string", description: "The thread to reply to, from get_workflow_state or get_thread." },
        text: { type: "string", minLength: 1, description: "The reply the spec owner reads." },
        codesVersion: { type: "string", description: "The codesVersion of the get_items or get_workflow_state read the codes of the reply's marked mentions and of pointTo come from; needed when it holds either." },
        findings: FINDINGS_PROPERTY,
        choices: CHOICES_PROPERTY,
        proposal: PROPOSAL_PROPERTY,
        pointTo: POINTER_PROPERTY,
      },
      required: ["threadId", "text"],
      additionalProperties: false,
    },
  },
  run: (store, args, scope, agent) => {
    const reply = parseReply(store, stringArgument(args, "threadId"), stringArgument(args, "text"), args.codesVersion, []);
    const notes = parseNotes(store, scope, args, "The reply");
    // What a pointer names by code is named by the codes of the read it comes from.
    if (args.pointTo != null) {
      if (typeof args.codesVersion !== "string") throw new UserFacingError("A reply with pointTo needs the codesVersion of the get_items or get_workflow_state read its codes come from.");
      requireCodesVersion(store, args);
    }
    const pointer = parsePointer(store, scope, args.pointTo, []);
    const thread = store.threads.find(({ id }) => id === reply.threadId);
    // Only the agent the thread is assigned to answers it, and only it gives findings; any other agent's message leaves it waiting.
    const answering = thread == null ? null : heldByCaller(scope, agent, thread);
    if ((notes.findings.length > 0 || notes.choices.length > 0 || notes.proposal != null) && answering == null) {
      throw new UserFacingError(`Thread ${reply.threadId} is not assigned to you now, so you may add a message to it but give no findings, choices or proposal.`);
    }
    if (answering != null && thread != null) {
      const problems = notesProblems(store, thread, notes, new Set());
      if (problems.length > 0) throw new UserFacingError(problems.join("\n"));
    }
    const name = agent?.label ?? "An agent";
    store.answerThreads([agent == null ? reply : { ...reply, annotations: replyAnnotation({ agentId: agent.id, ...markOwnWork(store, scope, agent.id, notes) }) }], { kind: "agent", name });
    const found = deskOf(scope);
    if (found != null && agent != null) {
      if (answering != null) found.desk.answered(found.moduleId, reply.threadId);
      else found.desk.agentMessaged({ moduleId: found.moduleId, threadId: reply.threadId }, agent.id);
    }
    return [
      answering == null ? "Replied. If the thread waits for an agent, it still does." : "Replied, answering the thread; your assignment to it ended, and the spec owner reads your reply.",
      ...(pointer == null ? [] : [pointOut(store, scope, pointer, [], [])]),
    ].join("\n");
  },
};

const createModuleTool: AgentTool = {
  makes: "module change",
  description: {
    name: "create_module",
    description:
      "Create a module the spec owner asked for, empty. The spec owner's page stays where it is; pass module with the new module's name to read and write it.",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string", minLength: 1, description: "The module's name, as the spec owner gave it." } },
      required: ["name"],
      additionalProperties: false,
    },
  },
  run: (_store, args, scope) => {
    const name = stringArgument(args, "name");
    scope.addModule!(name);
    return `Created the module. Pass module: "${name.trim()}" to work on it; call get_workflow_state with it first.`;
  },
};

const reportCannotAnswerTool: AgentTool = {
  inModule: false,
  assigned: { argument: "id" },
  makes: null,
  description: {
    name: "report_cannot_answer",
    description:
      "Report that you cannot answer a thread assigned to you, with a text saying why, such as a question only the spec owner can settle. Your assignment to it then ends, and it still waits for an agent; the spec owner sees your text with it until they assign it again. Pass the id of the assignment that get_workflow_state or the channel event gives with the thread, not its thread_id.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "The id of the assignment that get_workflow_state or the channel event gives with the thread you cannot answer, not its thread_id." },
        reason: { type: "string", minLength: 1, description: "Why you cannot answer it, for the spec owner." },
      },
      required: ["id", "reason"],
      additionalProperties: false,
    },
  },
  run: (_store, args, scope, agent, assigned) => {
    if (scope.desk == null || agent == null) throw new UserFacingError("No thread is assigned to any agent in this project.");
    if (assigned == null) throw new UserFacingError("Pass the id get_workflow_state or the channel event gives with the thread you cannot answer.");
    const reason = stringArgument(args, "reason").trim();
    if (reason.length === 0) throw new UserFacingError("Say why you cannot answer the thread.");
    scope.desk.endAssignment(assigned.holder.assignmentId, "failed", reason);
    return "Reported. Your assignment to the thread ended; it waits for the spec owner, who sees your reason with it until they assign it again.";
  },
};

const READ_TOOLS: readonly AgentTool[] = [workflowStateTool, registerRulesTool, itemsTool, threadTool, threadsTool];

/** The read tools other modules give, each working on the module a call names, as get_items does. */
function addedReadTools(scope: WorkScope): AgentTool[] {
  return (scope.additions ?? []).flatMap(({ readTools = [] }) =>
    readTools.map((tool): AgentTool => ({
      description: tool.description,
      inModule: true,
      makes: null,
      run: (store, args, toolScope) => tool.run(store, args, toolScope.moduleName ?? null),
    })),
  );
}

function toolsFor(scope: WorkScope): AgentTool[] {
  return [...READ_TOOLS, ...addedReadTools(scope), writeTool, reorderTool, replyTool, ...(scope.desk == null ? [] : [reportCannotAnswerTool]), ...(scope.addModule == null ? [] : [createModuleTool])];
}

function toolNamed(name: string, scope: WorkScope): AgentTool {
  const tool = toolsFor(scope).find(({ description }) => description.name === name);
  if (tool == null) throw new UserFacingError(`No tool named ${name} is available now.`);
  return tool;
}

/** The kind of change a call of the tool makes, as its step names it; null for a tool that only reads. */
export function agentToolChange(name: string, scope: WorkScope = {}): ChangeKind | null {
  return toolNamed(name, scope).makes;
}

/** The read tools, which an agent can call in every state of the project. */
export function readToolDescriptions(): AgentToolDescription[] {
  return READ_TOOLS.map((tool) => describedTool(tool, {}));
}

/**
 * The tools an agent works with on an open project. Signing and resolving
 * threads stay with the spec owner, so no tool does either.
 */
export function agentToolDescriptions(scope: WorkScope = {}): AgentToolDescription[] {
  return toolsFor(scope).map((tool) => describedTool(tool, scope));
}

const MODULE_PROPERTY = {
  type: "string",
  description: "Another module to work on, as get_workflow_state lists it under otherModules; the module the spec owner has open when left out. Its codes and codesVersion are that module's. Working on it does not move the spec owner's page.",
};

/** A tool as it is listed: one that works on any module takes module while the project has other modules. */
function describedTool(tool: AgentTool, scope: WorkScope): AgentToolDescription {
  if (!tool.inModule || scope.otherModule == null) return tool.description;
  const schema = tool.description.inputSchema as { properties?: Record<string, unknown> };
  return { ...tool.description, inputSchema: { ...schema, properties: { ...schema.properties, module: MODULE_PROPERTY } } };
}

/**
 * Run a tool on the module of the assigned thread it names, if it names
 * one, else on the module `args.module` names, else on the open one; another
 * module is read as it is, or changed without being shown.
 */
function runInModule(tool: AgentTool, shown: Store, args: Arguments, scope: WorkScope, agent: CallingAgent | null, assigned: HeldThread | null): string {
  const { module: named, ...rest } = args;
  if (named != null && typeof named !== "string") throw new UserFacingError("module must be a module's name.");
  if (assigned?.moduleName != null && named != null && named !== assigned.moduleName) {
    throw new UserFacingError(`The thread this call is about is in module “${assigned.moduleName}”, not “${named}”.`);
  }
  const name = assigned?.moduleName ?? named ?? null;
  if (!tool.inModule && assigned == null) return tool.run(shown, rest, scope, agent, assigned);
  if (assigned != null && assigned.moduleId === scope.moduleId) return tool.run(shown, rest, scope, agent, assigned);
  if (assigned != null && name == null) throw new UserFacingError("The thread this call is about is in a module this call cannot reach.");
  if (name == null || name === scope.moduleName) return tool.run(shown, rest, scope, agent, assigned);
  if (scope.otherModule == null) throw new UserFacingError("This project has no other module.");
  const other = scope.otherModule(name);
  const scoped: WorkScope = { ...scope, moduleName: other.name, moduleId: other.id };
  const run = (store: Store) => tool.run(store, rest, scoped, agent, assigned);
  return tool.makes == null ? run(other.store) : other.change(run);
}

/**
 * Run one tool for an agent, synchronously, so the host can take the call
 * as one change. Throws a message the agent can act on when the call fails.
 */
export function callAgentTool(store: Store, name: string, args: Arguments, scope: WorkScope = {}, agent: CallingAgent | null = null): string {
  const tool = toolNamed(name, scope);
  const assigned = assignedNamedBy(tool, args, scope, agent);
  return runInModule(tool, store, args, scope, agent, assigned);
}
