import type { AgentToolDescription } from "agents/interface";
import type { AgentId } from "agents/record";
import type { CallingAgent } from "agents/registry";
import type { ChangeKind } from "history";
import { UserFacingError } from "lib/errors";
import { isRecord } from "lib/json";
import type { Store } from "store";
import { uuid } from "utilities";
import {
  authorLabel,
  type ChangeOutcome,
  chosenItems,
  type FieldDefinition,
  isStageDefinition,
  type ItemChange,
  type ItemContent,
  type ItemVersion,
  LINK_REASON_LABELS,
  mapNamingValues,
  NOT_APPROVED_REASON_LABELS,
  parseUnitId,
  placeLabel,
  REGISTER_PROGRESS_LABELS,
  revisionOf,
  type Scope,
  signerLabel,
  type Thread,
  type ThreadAnswer,
  type ThreadMessage,
  versionIn,
  waitsForSpecOwner,
} from "workflow";

import { type Choice, choicesOf, type Finding, findingsOf, type NotedUnit, notedUnitId, proposalOf, type ProposedUnit, replyAnnotation, threadAsks } from "../annotations";
import type { Desk } from "../desk";
import type { PointedPlace } from "../pointers";
import type { ReplyChange } from "../record";
import { asksForProposal, type HeldThread, type OpenScope, PROPOSAL_RULE, type ScopeName, scopeName, scopeText } from "../waiting";
import { CallNames } from "./callNames";
import { FINGERPRINT_RULE, FingerprintIndex, type FoundItem } from "./fingerprintIndex";
import { replyRulesText } from "./replyRules";

type RecordContent = ItemContent;

/**
 * What agents work on: the open project's modules and its product level,
 * the one the spec owner has open, and the threads waiting for an agent.
 * Nothing here moves the spec owner's page.
 */
export interface AgentWork {
  /** The threads waiting for an agent and the agents that have them, and the modules and the product level they are in. */
  desk: Desk;
  /** The module or the product level the spec owner has open, which a call naming none works on. */
  shownId: string;
  labelOf: (agentId: AgentId) => string;
  /** Point the spec owner to a set of units with one text, offered as one and browsed one by one. */
  pointOut: (places: readonly PointedPlace[], text: string) => void;
  /** Add a module, leaving the spec owner's page where it is, and give its id; only while the project has modules. */
  addModule?: (name: string) => string;
  /** What other modules give agents through this interface. */
  additions: readonly AgentInterfaceAddition[];
}

/** What decides which tools agents have, whether a project is open or not. */
export type ToolSet = Pick<AgentWork, "desk" | "addModule" | "additions">;

/** How a tool another module gives reads the module or the product level a call works on, and the product level, null while the project has no modules, each named as agents name scopes, and every item named as agents name items. */
export interface AgentReading {
  scope: ScopeName;
  productLevel: ScopeName | null;
  fingerprints: FingerprintIndex;
}

function agentReading({ scope, fingerprints, work }: ToolCall): AgentReading {
  const productLevel = work.desk.productLevel();
  return { scope: scopeName(scope), productLevel: productLevel == null ? null : scopeName(productLevel), fingerprints };
}

/** A read tool another module gives agents. It works on the module or the product level a call names, or the open one, as get_items does. */
export interface AgentReadTool {
  description: AgentToolDescription;
  run(store: Store, args: Record<string, unknown>, reading: AgentReading): string;
}

/** What another module gives agents through this interface: more on each item get_items gives, and read tools of its own. */
export interface AgentInterfaceAddition {
  /** More on an item get_items gives, under `key`; `of` gives null for nothing. */
  itemDetails?: { key: string; of(store: Store, itemId: string, reading: AgentReading): unknown };
  readTools?: readonly AgentReadTool[];
}

type Arguments = Record<string, unknown>;

/** One call of a tool: the module or the product level it works on, the items of the project as agents name them, the calling agent, and the assignment of a thread to it that the call is about, if any. */
interface ToolCall {
  scope: OpenScope;
  fingerprints: FingerprintIndex;
  work: AgentWork;
  agent: CallingAgent;
  assigned: HeldThread | null;
}

interface AgentTool {
  description: AgentToolDescription;
  /** Takes `scope`, to work on another module or the product level than the open one; its schema gets the property. */
  takesScope?: boolean;
  /**
   * The argument naming, by its id, the assignment of a thread to the
   * calling agent that this call is about. The call then works on that
   * thread's module or product level, whatever the spec owner has open or
   * the call names.
   */
  assigned?: { argument: string };
  /** The kind of change a call makes, as its step names it; null for a tool that only reads. */
  makes: ChangeKind | null;
  run(args: Arguments, call: ToolCall): string;
}

function stringArgument(args: Arguments, name: string): string {
  const value = args[name];
  if (typeof value !== "string") throw new UserFacingError(`${name} must be a string.`);
  return value;
}

/** Whether a value an agent sent is a list of texts, such as fingerprints. */
function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

/** Why a list of fingerprints an agent sent is not one, as a refusal names it. */
function notFingerprints(label: string, name: string): string {
  return `${label}: ${name} must be a list of fingerprints.`;
}

function optionalStrings(args: Record<string, unknown>, name: string, label: string): string[] | undefined {
  const value = args[name];
  if (value == null) return undefined;
  if (!isStringList(value)) throw new UserFacingError(notFingerprints(label, name));
  return value;
}

/** The register an agent named; refused, listing the registers, when it names none, with `label` saying where it was named, if anywhere but the call itself. */
function registerNamed(store: Store, name: unknown, label: string | null = null): string {
  if (!store.workflow.isRegister(name)) {
    const problem = `no register ${JSON.stringify(name)}. The registers are ${store.workflow.registerIds.join(", ")}.`;
    throw new UserFacingError(label == null ? `There is ${problem}` : `${label}: there is ${problem}`);
  }
  return name;
}

/** A version as an agent reads it: its text and marks as the page shows them, its fields and links, each item it names or mentions named as agents name items, and whether it is removed. */
function versionView(store: Store, fingerprints: FingerprintIndex, kind: string | null, version: ItemVersion): Record<string, unknown> {
  const fields = kind == null
    ? version.content
    : mapNamingValues(store.workflow.kind(kind).fields, version.content, {
        items: (value, field) => {
          const named = chosenItems(value).map((id) => fingerprints.nameOf(id));
          return field.single ? (named[0] ?? null) : named;
        },
        text: (text) => fingerprints.readText(text),
      });
  const marks = kind == null ? [] : store.marksOf(kind, version.content);
  return {
    ...(kind == null ? {} : { text: fingerprints.readText(store.shownText(kind, version.content)) }),
    ...(marks.length === 0 ? {} : { marks }),
    fields,
    references: version.references.map((id) => fingerprints.nameOf(id)),
    dependencies: version.dependencies.map((id) => fingerprints.nameOf(id)),
    ...(version.removed ? { removed: true } : {}),
  };
}

/** One item as an agent works with it: its code and fingerprint, state, fields and links, and what changed since it was signed. */
function itemView(store: Store, fingerprints: FingerprintIndex, id: string, labelOf: (agentId: AgentId) => string): Record<string, unknown> {
  const state = store.itemState(id)!;
  const now = versionView(store, fingerprints, state.itemKind, state.version);
  const sinceSigned: Record<string, unknown> = {};
  if (state.signature != null && !state.signatureCounts) {
    const signed = versionView(store, fingerprints, state.itemKind, state.signature.version);
    for (const key of ["text", "fields", "references", "dependencies"] as const) {
      if (JSON.stringify(signed[key]) !== JSON.stringify(now[key])) sinceSigned[key] = signed[key];
    }
    if (state.signature.version.scope !== state.version.scope) sinceSigned.scope = state.signature.version.scope;
    if (state.signature.version.removed !== state.version.removed) sinceSigned.removed = state.signature.version.removed;
  }
  const dependents = store.dependentsOutOfDate(id);
  return {
    code: state.code,
    fingerprint: fingerprints.nameOf(id).fingerprint,
    kind: state.itemKind,
    ...(state.removed ? { removed: true } : {}),
    approved: state.approved,
    ...(state.approved ? {} : { notApprovedBecause: state.reasons.map((reason) => NOT_APPROVED_REASON_LABELS[reason]) }),
    ...now,
    ...(state.outOfDateCauses.length === 0
      ? {}
      : {
          outOfDateBecause: state.outOfDateCauses.map((cause) => ({
            item: fingerprints.nameOf(cause.id),
            reasons: cause.reasons.map((reason) => LINK_REASON_LABELS[reason]),
          })),
        }),
    ...(dependents.length === 0 ? {} : { makesOutOfDate: dependents.map(({ id: dependent }) => fingerprints.nameOf(dependent)) }),
    ...(state.signature == null
      ? { signature: "never signed" }
      : { signedBy: signerLabel(state.signature.signer), ...(state.signature.set == null ? {} : { signedInSetProposedBy: labelOf(state.signature.set.agentId) }), signatureCounts: state.signatureCounts }),
    ...(Object.keys(sinceSigned).length === 0 ? {} : { sinceSigned }),
    ...(state.openThread == null ? {} : { openThreadId: state.openThread.id }),
  };
}

/** A unit as an agent reads it named: its item, and for a coverage or an impact, which of them it is and the stage holding it. */
function unitView(fingerprints: FingerprintIndex, unitId: string): Record<string, unknown> {
  const address = parseUnitId(unitId);
  return { item: fingerprints.nameOf(address.itemId), ...(address.kind === "item" ? {} : { unit: address.kind, stage: address.stage }) };
}

/**
 * The unit a thread is on. A removed unit keeps the code it had then, which
 * another item may hold now, so it is named as removed, with what it said,
 * by which a reply names it.
 */
function threadUnit(fingerprints: FingerprintIndex, thread: Thread): Record<string, unknown> {
  if (thread.unitId == null) return { on: "the register itself" };
  return thread.removedUnit == null
    ? { unit: unitView(fingerprints, thread.unitId) }
    : { unit: `${thread.removedUnit.name} (removed)`, unitRemoved: true, removedUnitText: fingerprints.readText(thread.removedUnit.text) };
}

/** How the calling agent reads threads: whom each waits for and who wrote each message; each thread read is noted. */
interface ThreadReading {
  status(thread: Thread): string;
  /** An agent, by its id, as the spec owner reads it. */
  labelOf(agentId: AgentId): string;
  author(message: ThreadMessage): string;
  read(thread: Thread): void;
}

/** The scope a noted unit is read in: for a coverage or an impact, the scope that holds its item, the one a call works on or another; for an item, the one a call works on, which finds an item of any scope; null once it is gone. */
function holderOf(store: Store, noted: Pick<NotedUnit, "itemId" | "unit">): Scope | null {
  if (noted.unit == null) return store;
  return store.holderOf(noted.itemId)?.scope ?? null;
}

/** What a noted unit is now, as its note records it: an item's revision, or what a signature on a coverage or an impact covers; null once it is gone. */
function revisionNow(store: Store, noted: Pick<NotedUnit, "itemId" | "unit">): string | null {
  if (noted.unit == null) {
    const version = store.findLinked(noted.itemId)?.version;
    return version == null ? null : revisionOf(version);
  }
  return holderOf(store, noted)?.signingCovers(notedUnitId(noted)) ?? null;
}

/** How an agent reads the unit a note is on, named, and whether it changed since the note was given. */
function notedView(store: Store, fingerprints: FingerprintIndex, noted: NotedUnit): Record<string, unknown> {
  const now = revisionNow(store, noted);
  return { ...unitView(fingerprints, notedUnitId(noted)), ...(now != null && now !== noted.revision ? { changedSince: true } : {}) };
}

/** A reply's findings as an agent reads them: those that share a rule and how it is broken, as one finding naming each of their units. */
function findingsView(store: Store, fingerprints: FingerprintIndex, findings: readonly Finding[]): Record<string, unknown>[] {
  const groups = new Map<string, { rule: string; how: string; units: Record<string, unknown>[] }>();
  for (const finding of findings) {
    const key = JSON.stringify([finding.rule, finding.how]);
    const group = groups.get(key) ?? { rule: finding.rule, how: finding.how, units: [] };
    group.units.push(notedView(store, fingerprints, finding));
    groups.set(key, group);
  }
  return [...groups.values()];
}

function choiceView(store: Store, fingerprints: FingerprintIndex, choice: Choice): Record<string, unknown> {
  return { ...notedView(store, fingerprints, choice), choice: choice.choice };
}

function threadView(store: Store, fingerprints: FingerprintIndex, thread: Thread, reading: ThreadReading): Record<string, unknown> {
  reading.read(thread);
  return {
    threadId: thread.id,
    ...threadUnit(fingerprints, thread),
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
        text: fingerprints.readText(message.text),
        ...(message.withChanges ? { withChanges: message.withChanges } : {}),
        ...(findings.length === 0 ? {} : { findings: findingsView(store, fingerprints, findings) }),
        ...(choices.length === 0 ? {} : { choices: choices.map((choice) => choiceView(store, fingerprints, choice)) }),
        ...(proposal == null ? {} : { proposal: proposal.map(({ unitId }) => unitView(fingerprints, unitId)) }),
      };
    }),
  };
}

/** A thread with the item it is on, as get_items gives it, or that its unit is gone. */
function threadWithUnit(store: Store, fingerprints: FingerprintIndex, thread: Thread, reading: ThreadReading): Record<string, unknown> {
  const address = thread.unitId == null ? null : parseUnitId(thread.unitId);
  const isItem = address?.kind === "item" && store.itemState(address.itemId) != null;
  return {
    ...threadView(store, fingerprints, thread, reading),
    ...(isItem ? { item: itemView(store, fingerprints, address.itemId, reading.labelOf) } : {}),
  };
}

function coverageAndImpactViews(store: Store, fingerprints: FingerprintIndex, register: string): Record<string, unknown> {
  const coverages = store.coverageStates(register).map((coverage) => ({
    ...unitView(fingerprints, coverage.unitId),
    approved: coverage.approved,
    ...(coverage.approved ? {} : { notApprovedBecause: coverage.reasons.map((reason) => NOT_APPROVED_REASON_LABELS[reason]) }),
    referencedBy: coverage.referencing.map((id) => fingerprints.nameOf(id)),
    ...(coverage.openThread == null ? {} : { openThreadId: coverage.openThread.id }),
  }));
  const impacts = store.impactStates(register).map((impact) => {
    const kind = store.findLinked(impact.itemId)?.kind ?? null;
    return {
      ...unitView(fingerprints, impact.unitId),
      approved: impact.approved,
      ...(impact.approved ? {} : { notApprovedBecause: impact.reasons.map((reason) => NOT_APPROVED_REASON_LABELS[reason]) }),
      before: versionView(store, fingerprints, kind, impact.before),
      after: versionView(store, fingerprints, kind, impact.after),
      ...(impact.openThread == null ? {} : { openThreadId: impact.openThread.id }),
    };
  });
  return { coverages, impacts };
}

/** A refusal's text, for a parse that goes on to find every problem; any other error is a fault, and is thrown on. */
function refusal(error: unknown): string {
  if (!(error instanceof UserFacingError)) throw error;
  return error.message;
}

/**
 * What each parse of a call gives, each run whatever the others refuse, so
 * that `names` refuses the call at once with every problem they find and
 * every name that names no item.
 */
function parsedAll<Parsed extends unknown[]>(names: CallNames, parses: { [Index in keyof Parsed]: () => Parsed[Index] }): Parsed {
  const problems: string[] = [];
  const parsed = (parses as readonly (() => unknown)[]).map((parse) => {
    try {
      return parse();
    } catch (error) {
      problems.push(refusal(error));
      return undefined;
    }
  });
  names.refuse(problems);
  return parsed as Parsed;
}

/** The ids of the items an agent's links name, as `names` resolves them, leaving out each that names none, which `names` notes. */
function resolveLinks(names: CallNames, links: readonly string[], label: string, kept: readonly string[]): string[] {
  return links.flatMap((link) => {
    const id = names.link(link, label, kept);
    return id == null ? [] : [id];
  });
}

/** The fields an agent wrote, with the items its items fields choose and its text fields mention, at any depth, resolved to ids as `names` resolves them; the model checks the rest. Throws every problem of their shape at once. */
function parseFields(store: Store, names: CallNames, kind: string, value: unknown, label: string, kept: readonly string[]): ItemContent | undefined {
  if (value == null) return undefined;
  if (!isRecord(value)) throw new UserFacingError(`${label}: fields must be an object mapping field names to values.`);
  const problems: string[] = [];
  const fieldLabel = (field: { name: string }, path: Parameters<typeof placeLabel>[0]) => `${label}${placeLabel(path)}, ${field.name}`;
  const content = mapNamingValues(store.workflow.kind(kind).fields, value as RecordContent, {
    items: (written, field, path) => {
      if (written == null) return [];
      if (field.single && typeof written === "string") return resolveLinks(names, [written], fieldLabel(field, path), kept);
      if (!Array.isArray(written) || !written.every((name) => typeof name === "string")) {
        problems.push(`${fieldLabel(field, path)} must be ${field.single ? "one fingerprint" : "a list of fingerprints"} of a ${store.workflow.kind(field.of).label.toLowerCase()}.`);
        return [];
      }
      return resolveLinks(names, written as string[], fieldLabel(field, path), kept);
    },
    text: (text, field, path) => names.text(text, fieldLabel(field, path), kept),
  });
  if (problems.length > 0) throw new UserFacingError(problems.join("\n"));
  return content;
}

/** The item a change or a removal names, which the module or the product level a write works on holds. */
function itemOfScope(fingerprints: FingerprintIndex, scope: OpenScope, entry: Record<string, unknown>, label: string): FoundItem {
  const found = fingerprints.itemOf(stringArgument(entry, "item"), label);
  if (found.holder.id !== scope.id) throw new UserFacingError(`${label}: the item is of ${scopeText(found.holder)}; change it in a write with scope ${JSON.stringify(found.holder.id)}.`);
  return found;
}

/** A change as an agent sent it, its action told: an add, with the id its item gets, a change or a removal. */
type SentChange = { label: string; entry: Record<string, unknown> } & ({ action: "add"; id: string } | { action: "change" | "remove" });

/** The changes an agent sent, by place, each with its action, told here once; null at a place whose action is not told, with why among `problems`. */
interface SentChanges {
  sent: readonly (SentChange | null)[];
  problems: readonly string[];
}

/** Tell each change's action, giving each add the id its item gets, before anything names an item one of them adds. */
function sentChanges(value: unknown): SentChanges {
  if (!Array.isArray(value)) return { sent: [], problems: ["changes must be a list of { action, … }."] };
  const problems: string[] = [];
  const sent = value.map((entry, index): SentChange | null => {
    const label = `Change ${index + 1}`;
    if (!isRecord(entry)) {
      problems.push(`${label} must be an object.`);
      return null;
    }
    switch (entry.action) {
      case "add":
        return { label, entry, action: "add", id: uuid() };
      case "change":
      case "remove":
        return { label, entry, action: entry.action };
      default:
        problems.push(`${label}: action must be add, change or remove.`);
        return null;
    }
  });
  return { sent, problems };
}

/** How the items a call's changes add are named in it: the id of each, by the place of its change. */
function addsOf({ sent }: SentChanges): (string | null)[] {
  return sent.map((change) => (change?.action === "add" ? change.id : null));
}

/**
 * The changes an agent asked for, with every fingerprint resolved to the
 * item it names, and every "change:N" to the id the item add change N adds
 * gets. Throws every problem at once.
 */
function parseChanges(store: Store, fingerprints: FingerprintIndex, scope: OpenScope, { sent, problems: told }: SentChanges, names: CallNames): ItemChange[] {
  const problems = [...told];
  const changes = sent.flatMap((change): ItemChange[] => {
    if (change == null) return [];
    const { label, entry } = change;
    try {
      // What a change or an add sends, its links resolved; a change may keep the links its item holds, to items that are there or gone.
      // A list of links of the wrong shape is noted, and the change parsed on, so the call is refused with every problem.
      const linksOf = (name: "references" | "dependencies", kept: readonly string[]) => {
        const links = entry[name];
        if (links == null) return undefined;
        if (isStringList(links)) return resolveLinks(names, links, `${label}, ${name}`, kept);
        problems.push(notFingerprints(label, name));
        return undefined;
      };
      switch (change.action) {
        case "add": {
          // Its links need no register or kind, so they are checked even when those are wrong.
          const references = linksOf("references", []) ?? [];
          const dependencies = linksOf("dependencies", []) ?? [];
          const register = registerNamed(store, entry.register, label);
          const kinds = store.workflow.register(register).kinds;
          const kind = entry.kind ?? (kinds.length === 1 ? kinds[0]!.kind : undefined);
          if (typeof kind !== "string") {
            throw new UserFacingError(`${label}: name the kind, one of ${kinds.map(({ kind: name }) => name).join(", ")}.`);
          }
          if (!store.workflow.isKind(kind)) throw new UserFacingError(`${label}: there is no kind ${kind}.`);
          return [{ type: "add", id: change.id, register, kind, content: parseFields(store, names, kind, entry.fields, label, []) ?? {}, references, dependencies }];
        }
        case "change": {
          const { item } = itemOfScope(fingerprints, scope, entry, label);
          const kept = [...store.heldLinks(item)];
          const references = linksOf("references", kept);
          const dependencies = linksOf("dependencies", kept);
          return [{ type: "change", item: item.id, content: parseFields(store, names, item.kind, entry.fields, label, kept), references, dependencies }];
        }
        case "remove":
          return [{ type: "remove", item: itemOfScope(fingerprints, scope, entry, label).id }];
      }
    } catch (error) {
      problems.push(refusal(error));
      return [];
    }
  });
  if (problems.length > 0) throw new UserFacingError(problems.join("\n"));
  return changes;
}

/** What a reply gives besides its text: its findings, the choices it names and the proposal it gives, if any. */
interface SentNotes {
  findings: Finding[];
  choices: Choice[];
  proposal: ProposedUnit[] | null;
}

/** An answer as an agent sends it with a write, with what it gives besides its text. */
type SentAnswer = ThreadAnswer & SentNotes;

/** The answers an agent sends with a write, each reply's marked mentions tied to the items their fingerprints name; the store checks the rest of each reply, as it checks every message. */
function parseAnswers(store: Store, fingerprints: FingerprintIndex, scope: OpenScope, value: unknown, names: CallNames): SentAnswer[] {
  if (value == null) return [];
  if (
    !Array.isArray(value) ||
    !value.every((entry) => isRecord(entry) && typeof entry.threadId === "string" && typeof entry.reply === "string")
  ) {
    throw new UserFacingError("answers must be a list of { threadId, reply, findings, choices, proposal }.");
  }
  const problems: string[] = [];
  const answers = value.flatMap((entry: { threadId: string; reply: string; findings?: unknown; choices?: unknown; proposal?: unknown }): SentAnswer[] => {
    const label = `The reply to thread ${entry.threadId}`;
    try {
      return [{ threadId: entry.threadId, text: names.text(entry.reply, label), ...parseNotes(store, fingerprints, scope, entry, label) }];
    } catch (error) {
      problems.push(refusal(error));
      return [];
    }
  });
  if (problems.length > 0) throw new UserFacingError(problems.join("\n"));
  return answers;
}

/** A noted unit an agent names: an item by its fingerprint, or its coverage or impact with the stage that holds it; with the module or the product level holding it. Throws what is wrong. */
function parseNotedUnit(fingerprints: FingerprintIndex, entry: Record<string, unknown>, named: string): { noted: Omit<NotedUnit, "revision">; holder: OpenScope; kind: string | null; register: string } {
  if (typeof entry.item !== "string") throw new UserFacingError(`${named} names no item. Give its fingerprint.`);
  const unit = entry.unit ?? "item";
  if (unit !== "item" && unit !== "coverage" && unit !== "impact") throw new UserFacingError(`${named}: unit must be item, coverage or impact.`);
  const found = fingerprints.itemOf(entry.item, named);
  if (unit === "item") return { noted: { itemId: found.id }, holder: found.holder, kind: found.item.kind, register: found.register };
  const stage = entry.stage;
  const { store } = found.holder;
  if (typeof stage !== "string" || !store.workflow.isStage(stage)) throw new UserFacingError(`${named}: give the stage that holds the ${unit}.`);
  const noted = { itemId: found.id, unit: { kind: unit, stage } } as const;
  if (store.unitState(notedUnitId(noted)) == null) throw new UserFacingError(`${named}: the item has no ${unit} in ${store.workflow.register(stage).label}.`);
  return { noted, holder: found.holder, kind: null, register: stage };
}

/** What a noted unit is now, as a note records it. */
function revisionOfNoted(holder: Scope, noted: Omit<NotedUnit, "revision">): string {
  if (noted.unit == null) return revisionOf(holder.findLinked(noted.itemId)!.version);
  return holder.signingCovers(notedUnitId(noted))!;
}

/**
 * What a reply gives besides its text: findings, each naming a unit of any
 * module or the product level, a published rule that applies to it and how
 * the unit breaks it; choices, each naming a unit and what the choice is; and
 * a proposal, the units of the thread's register proposed for signing in one
 * act. Throws every problem at once, so the call changes nothing.
 */
function parseNotes(store: Store, fingerprints: FingerprintIndex, scope: OpenScope, value: { findings?: unknown; choices?: unknown; proposal?: unknown }, label: string): SentNotes {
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
        problems.push(refusal(error));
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
      const { noted, holder, kind, register } = parseNotedUnit(fingerprints, unitEntry, unitNamed);
      const { workflow } = holder.store;
      const rules = kind != null ? [workflow.publishedRules(kind)] : workflow.register(register).kinds.map(({ kind: stageKind }) => workflow.publishedRules(stageKind));
      if (!rules.some((published) => [...published.rules, ...published.shared].includes(rule))) {
        const whose = kind != null ? workflow.kind(kind).plural.toLowerCase() : `the items of ${workflow.register(register).label}`;
        throw new UserFacingError(`${unitNamed}: ${rule.length === 0 ? "the finding names no rule" : `“${rule}” is not a published rule of ${whose}`}. Give the rule exactly as get_register_rules publishes it, among the kind's rules or the shared rules.`);
      }
      return { ...noted, revision: revisionOfNoted(holder.store, noted), rule, how };
    });
  }).flat();
  const choices = each(value.choices, "choices", "{ item, unit, stage, choice }", (entry, named): Choice => {
    const { noted, holder } = parseNotedUnit(fingerprints, entry, named);
    const choice = typeof entry.choice === "string" ? entry.choice.trim() : "";
    if (choice.length === 0) throw new UserFacingError(`${named}: say what the choice is.`);
    return { ...noted, revision: revisionOfNoted(holder.store, noted), choice };
  });
  const proposal =
    value.proposal == null
      ? null
      : each(value.proposal, "proposal", "{ item, unit, stage }", (entry, named): ProposedUnit => {
          const { noted, holder } = parseNotedUnit(fingerprints, entry, named);
          if (holder.id !== scope.id) throw new UserFacingError(`${named}: a proposal holds only units of the module or the product level the thread is in.`);
          const unitId = notedUnitId(noted);
          return { unitId, covers: store.signingCovers(unitId)! };
        });
  if (problems.length > 0) throw new UserFacingError(problems.join("\n"));
  return { findings, choices, proposal };
}

/** What a reply gives, each note and proposed unit marked when the agent giving it has taken part in its unit now, as it gives it. */
function markOwnWork(store: Store, desk: Desk, agentId: AgentId, notes: SentNotes): SentNotes {
  const own = (noted: Pick<NotedUnit, "itemId" | "unit">) => {
    const holder = holderOf(store, noted);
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
  item: { type: "string", description: "The item's fingerprint, as a tool gives it, of any module or the product level." },
  unit: { type: "string", enum: ["item", "coverage", "impact"], description: "The item itself, the default, or its coverage or impact in stage." },
  stage: { type: "string", description: "For a coverage or an impact: the stage that holds it." },
};

const FINDINGS_PROPERTY = {
  type: "array",
  description:
    "Only from the agent the thread is assigned to: what the reply finds wrong, each finding naming one published rule, how it is broken, and every unit of any module or the product level that breaks it that way, so that units broken the same way share one finding. The rule applies to each unit: for an item, a rule of its kind; for a coverage or an impact, a rule of the kind of its stage's items. The spec owner sees the findings counted with the reply, and each on its unit while the unit is unchanged. A finding that names no unit, no such rule, or not how its units break it, or that is on a unit the reply's own changes touch, refuses the whole call and changes nothing.",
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

/** What a pointer names, before the write it comes with runs: a unit of any module or the product level, or an item the write adds by its change. */
type PointerTarget =
  | { kind: "unit"; place: PointedPlace }
  | { kind: "added"; itemId: string };

interface Pointer {
  targets: PointerTarget[];
  text: string;
}

const POINTER_PROPERTY = {
  type: "object",
  description: `A set of items, coverages and impacts, of any module or the product level, to point the spec owner to, with one text saying why the set needs them. The spec owner is offered a way to go to each in turn; nothing moves their focus. Name each by item, the item's fingerprint, with unit and stage for its coverage or impact; or, for an item this write adds, by change instead of item. A member that names nothing, or a change that adds no item, or a text missing or longer than ${POINTER_TEXT_LIMIT} characters, refuses the whole call and changes nothing.`,
  properties: {
    units: {
      type: "array",
      minItems: 1,
      items: {
        type: "object",
        properties: {
          ...NOTED_UNIT_PROPERTIES,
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

/** One member of a pointer's set, checked against the project as it is before the write and the changes it sends; none for a change that adds no item, which `names` notes. */
function parsePointerTarget(fingerprints: FingerprintIndex, value: unknown, names: CallNames, label: string): PointerTarget[] {
  if (!isRecord(value)) throw new UserFacingError(`${label} must be an object naming an item, coverage or impact.`);
  if (value.change == null) {
    const { noted, holder, register } = parseNotedUnit(fingerprints, value, label);
    return [{ kind: "unit", place: { scopeId: holder.id, register, unitId: notedUnitId(noted) } }];
  }
  if (value.item != null) throw new UserFacingError(`${label} names an item by item or by change, not both.`);
  if ((value.unit ?? "item") !== "item") throw new UserFacingError(`${label}: change names the item it adds; name a coverage or an impact by item and stage.`);
  const itemId = names.unit(value.change, label);
  return itemId == null ? [] : [{ kind: "added", itemId }];
}

/**
 * The pointer an agent sent, checked against the project as it is before
 * the write and the changes it sends; null when it sent none. Throws what
 * is wrong with it, so the call changes nothing.
 */
function parsePointer(fingerprints: FingerprintIndex, value: unknown, names: CallNames): Pointer | null {
  if (value == null) return null;
  if (!isRecord(value)) throw new UserFacingError("pointTo must be an object with the units to point to and a text.");
  const problems: string[] = [];
  const text = typeof value.text === "string" ? value.text.trim() : "";
  if (text.length === 0) problems.push(`pointTo gives no text. Say in at most ${POINTER_TEXT_LIMIT} characters why the set needs the spec owner.`);
  if (text.length > POINTER_TEXT_LIMIT) problems.push(`pointTo's text is ${text.length} characters long. Shorten it to at most ${POINTER_TEXT_LIMIT}.`);
  const units: unknown[] = Array.isArray(value.units) ? value.units : [];
  if (units.length === 0) problems.push("pointTo names nothing. Give units, the items, coverages and impacts to point to.");
  const targets = units.flatMap((entry, index): PointerTarget[] => {
    try {
      return parsePointerTarget(fingerprints, entry, names, `pointTo unit ${index + 1}`);
    } catch (error) {
      problems.push(refusal(error));
      return [];
    }
  });
  if (problems.length > 0) throw new UserFacingError(problems.join("\n"));
  return { targets, text };
}

/** Point the spec owner to what a pointer names, once its write ran; the line the reply says it with. */
function pointOut(store: Store, work: AgentWork, scope: OpenScope, pointer: Pointer): string {
  const places = pointer.targets.map((target): PointedPlace =>
    target.kind === "unit" ? target.place : { scopeId: scope.id, register: store.locate(target.itemId)!.register, unitId: target.itemId },
  );
  work.pointOut(places, pointer.text);
  return `The spec owner is offered a way to go to ${places.map(({ unitId }) => store.unitLabel(unitId)).join(", ")}.`;
}

/** Every item's code, by id, before a write runs. */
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
 * An item a write or a reorder names, as its reply names it: by the code it
 * had before, with its code now where that moved, or that it is out of its
 * register once removed; and by the fingerprint it goes by now, while the
 * project keeps it.
 */
function leftNamed(store: Store, fingerprints: FingerprintIndex, itemId: string, codeBefore: string | undefined): string {
  const { shownAs, fingerprint } = fingerprints.nameOf(itemId);
  const left = store.holderOf(itemId) == null;
  const code = left || codeBefore == null || codeBefore === shownAs ? (codeBefore ?? shownAs) : `${codeBefore} → ${shownAs}`;
  const notes = [...(left ? ["removed, out of its register"] : []), ...(fingerprint == null ? [] : [`fingerprint ${fingerprint}`])];
  return `${code} (${notes.join("; ")})`;
}

/** What a write did, each item it names as `leftNamed` names it. */
function outcomeLines(store: Store, fingerprints: FingerprintIndex, outcome: ChangeOutcome, codesBefore: ReadonlyMap<string, string>): string[] {
  const named = (ids: readonly string[]) => ids.map((id) => leftNamed(store, fingerprints, id, codesBefore.get(id))).join(", ");
  return [
    ...(outcome.added.length === 0 ? [] : [`Added: ${named(outcome.added)}.`]),
    ...(outcome.changed.length === 0 ? [] : [`Changed: ${named(outcome.changed)}.`]),
    ...(outcome.removed.length === 0 ? [] : [`Removed: ${named(outcome.removed)}.`]),
    ...(outcome.unchanged.length === 0 ? [] : [`Left as they were, since nothing in them changed: ${named(outcome.unchanged)}.`]),
  ];
}

const REGISTER_PROPERTY = { type: "string", description: "A register id, as get_workflow_state lists them." };

/** The wait of a thread of the module or the product level a call works on; null when the thread does not wait for an agent. */
function waitOf(scope: OpenScope, work: AgentWork, thread: Thread): ReturnType<Desk["waitingIn"]> {
  return work.desk.waitingIn(scope.id, thread.id);
}

/** The wait of a thread assigned to the calling agent; null when the thread is not assigned to it. */
function heldByCaller(scope: OpenScope, work: AgentWork, agent: CallingAgent, thread: Thread): HeldThread | null {
  const waiting = waitOf(scope, work, thread);
  return waiting?.holder != null && waiting.holder.agentId === agent.id ? (waiting as HeldThread) : null;
}

/** How the calling agent reads threads: whom each waits for, who wrote each message, and that it read each. */
function readingOf(scope: OpenScope, work: AgentWork, agent: CallingAgent): ThreadReading {
  return {
    status: (thread) => {
      if (thread.resolution != null) return "resolved";
      const waiting = waitOf(scope, work, thread);
      if (waiting == null) return waitsForSpecOwner(thread) ? "waiting for the spec owner" : "open; no agent is to answer it";
      if (waiting.holder == null) return "waiting for the spec owner to assign it to an agent";
      return waiting.holder.agentId === agent.id ? "waiting for you" : "assigned to another agent";
    },
    labelOf: work.labelOf,
    author: (message: ThreadMessage) => (message.author.kind === "person" ? "spec owner" : authorLabel(message.author, work.labelOf)),
    read: (thread) => work.desk.noteRead(agent.id, scope.id, thread.id),
  };
}

/** The threads assigned to the calling agent in the module or the product level a call works on. */
function assignedToCaller(scope: OpenScope, work: AgentWork, agent: CallingAgent): { thread: Thread; waiting: HeldThread }[] {
  return work.desk
    .held()
    .filter((waiting) => waiting.scopeId === scope.id && waiting.holder.agentId === agent.id)
    .flatMap((waiting) => {
      const thread = scope.store.threads.find(({ id }) => id === waiting.thread.id);
      return thread == null ? [] : [{ thread, waiting }];
    });
}

/** The thread a tool call names by the id of its assignment to the calling agent; null when the tool or the call names none. */
function assignedNamedBy(tool: AgentTool, args: Arguments, work: AgentWork, agent: CallingAgent): HeldThread | null {
  const named = tool.assigned;
  if (named == null) return null;
  const value = args[named.argument];
  if (value == null) return null;
  if (typeof value !== "string") throw new UserFacingError(`${named.argument} must be the id given with a thread assigned to you.`);
  return work.desk.requireAssigned(agent.id, value);
}

/** The register each change changes. */
function registersChangedBy(store: Store, changes: readonly ItemChange[]): string[] {
  return [...new Set(changes.flatMap((change) => {
    const register = change.type === "add" ? change.register : store.locate(change.item)?.register;
    return register == null ? [] : [register];
  }))];
}

/** Each item a write is about to change or remove, by id, with its kind and its version now. */
function versionsBefore(store: Store, changes: readonly ItemChange[]): Map<string, { kind: string; version: ItemVersion }> {
  return new Map(changes.flatMap((change) => {
    if (change.type === "add") return [];
    const linked = store.findLinked(change.item);
    return linked == null ? [] : [[change.item, { kind: linked.kind, version: linked.version }] as const];
  }));
}

/**
 * The item changes a write made, each item with its version before, none for
 * one it added, and after: an item it removed as read before, now removed,
 * since the project may have let it go once nothing names it.
 */
function changesMade(store: Store, outcome: ChangeOutcome, before: ReadonlyMap<string, { kind: string; version: ItemVersion }>): ReplyChange[] {
  const now = (itemId: string): ReplyChange => {
    const linked = store.findLinked(itemId)!;
    return { itemId, kind: linked.kind, before: before.get(itemId)?.version ?? null, after: linked.version };
  };
  const removed = (itemId: string): ReplyChange => {
    const { kind, version } = before.get(itemId)!;
    return { itemId, kind, before: version, after: versionIn(version.scope, { ...version, removed: true }) };
  };
  return [...outcome.added.map(now), ...outcome.changed.map(now), ...outcome.removed.map(removed)];
}

const workflowStateTool: AgentTool = {
  makes: null,
  description: {
    name: "get_workflow_state",
    description:
      "Get the workflow state of a module or the product level: the one the spec owner has open, or the one scope names. It says whether every register is complete, and for each register its registerKind (stage, or another register kind, which is never closed), for a stage whether it is open (every stage it builds on is complete, so it can be written, signed and discussed) or closed, its progress (empty, in progress, complete), how many of its items, coverages and impacts are approved out of how many, what in it is signable, whether its items, and whether its coverages and impacts, can be signed in a set (signedInSet), and its open threads. Its open threads include those on the register itself. threadsAssignedToYou lists the threads of what you read that the spec owner assigned to you, each with the id of its assignment, which you pass back, its thread and what it asks: an answer to the spec owner's message, or the update or a review of the thread's register. scope names what it reads, and otherScopes each other module and the product level, each by the id to pass as scope, a module with its name too. Each item it names comes with its code and its fingerprint.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  takesScope: true,
  run: (_args, { scope, fingerprints, work, agent }) => {
    const { store } = scope;
    const mine = assignedToCaller(scope, work, agent);
    const reading = readingOf(scope, work, agent);
    const registers = store.workflow.registerIds.map((register) => {
      const summary = store.registerSummary(register);
      const definition = store.workflow.register(register);
      return {
        register,
        label: definition.label,
        registerKind: definition.registerKind.name,
        ...(isStageDefinition(definition) ? { buildsOn: definition.buildsOn, state: summary.open === true ? "open" : "closed" } : {}),
        progress: REGISTER_PROGRESS_LABELS[summary.progress],
        approved: `${summary.approved} of ${summary.total}`,
        signable: summary.signable,
        signedInSet: definition.signedInSet,
        openThreads: store.threadsOfRegister(register).filter(({ resolution }) => resolution == null).map((thread) => threadView(store, fingerprints, thread, reading)),
      };
    });
    return JSON.stringify({
      scope: scopeName(scope),
      otherScopes: work.desk.scopes().filter(({ id }) => id !== scope.id).map(scopeName),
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
        ...threadUnit(fingerprints, thread),
        register: thread.register,
      })),
    });
  },
};

/** A field as get_register_rules describes it, a record's fields or a one-of's alternatives within it. */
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
    ...(field.type === "one of" ? { alternatives: field.alternatives.map(fieldView) } : {}),
  };
}

const registerRulesTool: AgentTool = {
  makes: null,
  description: {
    name: "get_register_rules",
    description:
      "Read the published rules of each kind of item one register holds, the same the spec owner reads and signs against, and the shared rules every kind follows. For each kind: the question its items answer, which decides what belongs in an item of it; its own rules; its code and fields; the kinds of the stages it builds on whose coverage its items give; what it must reference: for each entry, at least one item of any of its kinds, and with when only an item whose field holds that option, such as a requirement whose type is constraint; the kinds it never references; the single items it counts as referencing or depending on without listing them; an example of its fields where the shape is not plain; and examples: one item of the kind, then items of other kinds, or wrong items of the same kind, that could pass for one, each with why it is not. Each field has a type: text; choice, one of its options; flag, true or false; texts, a list of texts; items, a list of fingerprints of items of the kind it chooses, or one fingerprint, never a list, when single, which count as the item's references when that kind is in a stage this stage builds on, or as its dependencies when it is in this register or in a register whose items this register's items may depend on, and are never listed again in references or dependencies; record, an object of its own fields, or null for none; one of, an object holding exactly one of its alternatives under that alternative's name, or null for none; records, a list of such objects, one per entry. A field with shownAfter holds only what follows those words. A refused write names the field by its place, such as \"AT-01, Then step 2: Comparison\". Read them before writing a register. Pass scope for a register of another module or the product level.",
    inputSchema: { type: "object", properties: { register: REGISTER_PROPERTY }, required: ["register"], additionalProperties: false },
  },
  takesScope: true,
  run: (args, { scope: { store } }) => {
    const register = store.workflow.register(registerNamed(store, args.register));
    return JSON.stringify({
      register: register.id,
      label: register.label,
      ...(isStageDefinition(register) ? { buildsOn: register.buildsOn } : {}),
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
function itemDetails(call: ToolCall, itemId: string): Record<string, unknown> {
  return Object.fromEntries(
    call.work.additions.flatMap(({ itemDetails: details }) => {
      const given = details?.of(call.scope.store, itemId, agentReading(call));
      return details == null || given == null ? [] : [[details.key, given]];
    }),
  );
}

const itemsTool: AgentTool = {
  makes: null,
  description: {
    name: "get_items",
    description:
      `List one register's items in the order the page shows them: each with its code and fingerprint, kind, whether it is approved and if not why, its text as the spec owner reads it, its fields, its references and dependencies, what makes it out of date, which items it makes out of date, who signed it, what its last signature covered where that differs from it now (sinceSigned), and its open thread; each item it names, in an items field, a link or a marked mention, by its code and fingerprint. Read without items to also get the register's coverages and impacts. Pass items, as fingerprints, to read only those. Pass scope to read a register of another module or the product level without opening it. ${FINGERPRINT_RULE}`,
    inputSchema: {
      type: "object",
      properties: {
        register: REGISTER_PROPERTY,
        items: { type: "array", items: { type: "string" }, description: "The fingerprints of the items to read; all of the register's items when left out." },
      },
      required: ["register"],
      additionalProperties: false,
    },
  },
  takesScope: true,
  run: (args, call) => {
    const { scope: { store }, fingerprints } = call;
    const register = registerNamed(store, args.register);
    const all = store.itemsOf(register).map(({ id }) => id);
    const wanted = optionalStrings(args, "items", "get_items");
    const chosen = wanted == null
      ? all
      : wanted.map((fingerprint) => {
          const { id } = fingerprints.itemOf(fingerprint, "get_items");
          if (!all.includes(id)) throw new UserFacingError(`get_items: ${fingerprint} names an item that ${store.registerLabel(register)} here does not hold.`);
          return id;
        });
    return JSON.stringify({
      register,
      items: chosen.map((id) => ({ ...itemView(store, fingerprints, id, call.work.labelOf), ...itemDetails(call, id) })),
      ...(wanted == null ? coverageAndImpactViews(store, fingerprints, register) : {}),
    });
  },
};

const threadTool: AgentTool = {
  takesScope: true,
  makes: null,
  description: {
    name: "get_thread",
    description:
      "Read one thread, open or resolved: whom it waits for; what it is on, a unit or the register itself, and for a thread opened by asking for its register to be updated or reviewed, what it asks; every message, with who wrote it, when, and the findings it gives, each with its item, the rule and how, and whether the item changed since; for an item, the item as get_items gives it; for a removed unit, what it said when it was removed (removedUnitText), by which a reply names it. A marked mention in a message reads [CODE](item:FINGERPRINT), by the item's code and fingerprint now, or by what the item said once it is gone; any other code in a message is plain text. A channel event about a thread assigned to you names the thread.",
    inputSchema: {
      type: "object",
      properties: { threadId: { type: "string", description: "The thread to read." } },
      required: ["threadId"],
      additionalProperties: false,
    },
  },
  run: (args, { scope, fingerprints, work, agent }) => {
    const threadId = stringArgument(args, "threadId");
    const thread = scope.store.threads.find(({ id }) => id === threadId);
    if (thread == null) throw new UserFacingError(`There is no thread ${threadId}.`);
    return JSON.stringify(threadWithUnit(scope.store, fingerprints, thread, readingOf(scope, work, agent)));
  },
};

const threadsTool: AgentTool = {
  takesScope: true,
  makes: null,
  description: {
    name: "get_threads",
    description:
      "Read every thread of the module or the product level, open and resolved, with all their messages and their findings and, for an item, the item as get_items gives it, oldest first; pass a register to read only its threads, including those on the register itself and those whose unit was removed. Messages read as in get_thread.",
    inputSchema: { type: "object", properties: { register: REGISTER_PROPERTY }, additionalProperties: false },
  },
  run: (args, { scope, fingerprints, work, agent }) => {
    const { store } = scope;
    const threads = args.register == null ? store.threads : store.threadsOfRegister(registerNamed(store, args.register));
    const reading = readingOf(scope, work, agent);
    return JSON.stringify(threads.map((thread) => threadWithUnit(store, fingerprints, thread, reading)));
  },
};

const ANSWERS_PROPERTY = {
  type: "array",
  description:
    `The open threads assigned to you that these changes answer, each with a reply telling the spec owner what changed, and the findings, choices and proposal it gives. get_workflow_state lists them. Your reply ends your assignment to the thread. A thread in a stage these changes close is answered once that stage is open again. The fingerprints of marked mentions are those of the items before this write. ${replyRulesText()}`,
  items: {
    type: "object",
    properties: { threadId: { type: "string" }, reply: { type: "string", minLength: 1 }, findings: FINDINGS_PROPERTY, choices: CHOICES_PROPERTY, proposal: PROPOSAL_PROPERTY },
    required: ["threadId", "reply"],
    additionalProperties: false,
  },
};

const writeTool: AgentTool = {
  takesScope: true,
  makes: "write of items",
  description: {
    name: "write_items",
    description:
      `Write, change and remove items of any registers that are not closed stages, of the module or the product level the call works on, all or none, following the published rules of each kind of item, from get_register_rules. Name each item by its fingerprint, as a tool gives it, whichever module or the product level holds it. An item missing a required field, referencing none of a kind it must reference, or breaking a rule of its kind (such as a name another item already has, a value of the wrong type, or an operation a step does not offer), is refused with each problem; the rules are checked once all the changes are applied, so their order does not matter. One write never changes a stage together with a stage that builds on it: change the earlier stage, and the later one once the earlier is complete again. Name an item this write adds, wherever a fingerprint goes, as "change:N", N being the place of its add change among the changes, counting from 1, so one write can add items that name each other. An added or changed item rests on the current versions of what it references and depends on; an item changed to exactly what it was stays as it was. Removing an item marks it as removed, a change the spec owner signs like any other: a signed item keeps its place and code until its removal is signed, and an item never signed leaves its register at once. A removed item is neither changed nor removed again. A reference links to an item of a stage this stage builds on; a dependency links to an item the register kind of its register lets it depend on, as get_register_rules publishes in the shared rules, of any module or the product level. The reply names each item the write added, changed, removed or left, by its code and the fingerprint it goes by now, so you can go on naming them without reading them again. Pass answers to reply, with findings, to the threads assigned to you that these changes answer, and pointTo to point the spec owner to a set of items, coverages and impacts that need them. Only the spec owner signs and resolves threads. ${FINGERPRINT_RULE}`,
    inputSchema: {
      type: "object",
      properties: {
        changes: {
          type: "array",
          items: {
            type: "object",
            properties: {
              action: { type: "string", enum: ["add", "change", "remove"] },
              register: { type: "string", description: "For add: the register id." },
              kind: { type: "string", description: "For add: the kind of item, when the register holds several." },
              item: { type: "string", description: "For change and remove: the item's fingerprint." },
              fields: {
                type: "object",
                description: "For add and change: the item's fields by name, as get_register_rules lists them: a text or choice field as text, a flag as true or false, a texts field as a list of texts, an items field as a list of fingerprints, or one fingerprint when single, each fingerprint or \"change:N\" for an item this write adds, a record field as an object of its fields, a records field as a list of such objects, items fields within them as fingerprints too; such as a user story's {\"targetUsers\": [\"<fingerprint>\"], \"outcome\": \"…\", \"reason\": \"…\", \"priority\": \"P1\"}. A text field marks an item as mentioned as [CODE](item:FINGERPRINT), as get_items gives it, or an item this write adds as [](change:N). get_register_rules gives an example of the fields of an operation and of an abstract test. null empties an optional field. A change replaces only the fields it names, a records field as a whole.",
              },
              references: { type: "array", items: { type: "string" }, description: "The fingerprints of the items it references, besides those its items fields choose, or \"change:N\" for an item this write adds; a change replaces them all." },
              dependencies: { type: "array", items: { type: "string" }, description: "The fingerprints of the items it depends on, or \"change:N\" for an item this write adds; a change replaces them all." },
            },
            required: ["action"],
            additionalProperties: false,
          },
        },
        answers: ANSWERS_PROPERTY,
        pointTo: POINTER_PROPERTY,
      },
      required: ["changes"],
      additionalProperties: false,
    },
  },
  run: (args, { scope, fingerprints, work, agent }) => {
    const { store } = scope;
    const { desk } = work;
    const sent = sentChanges(args.changes);
    const names = new CallNames(fingerprints, addsOf(sent));
    const [changes, answers, pointer] = parsedAll<[ItemChange[], SentAnswer[], Pointer | null]>(names, [
      () => parseChanges(store, fingerprints, scope, sent, names),
      () => parseAnswers(store, fingerprints, scope, args.answers, names),
      () => parsePointer(fingerprints, args.pointTo, names),
    ]);
    const touched = touchedBy(store, changes);
    const notesProblemsFound = answers.flatMap((answer) => {
      const thread = store.threads.find(({ id }) => id === answer.threadId);
      return thread == null ? [] : notesProblems(store, thread, answer, touched);
    });
    if (notesProblemsFound.length > 0) throw new UserFacingError(notesProblemsFound.join("\n"));
    const othersHold = desk.held().some((waiting) => waiting.scopeId === scope.id && waiting.holder.agentId !== agent.id);
    const problems = desk.writeProblems(
      agent.id,
      { scopeId: scope.id, registers: registersChangedBy(store, changes), closes: othersHold && changes.length > 0 ? store.registersClosedBy(changes) : [], answers: answers.map(({ threadId }) => threadId) },
      work.labelOf,
    );
    if (problems.length > 0) throw new UserFacingError(problems.join("\n"));
    const codesBefore = codesNow(store);
    const before = versionsBefore(store, changes);
    const replies = answers.map(({ findings, choices, proposal, ...answer }) => ({ ...answer, annotations: replyAnnotation(markOwnWork(store, desk, agent.id, { findings, choices, proposal })) }));
    const outcome = store.writeItems(changes, replies.length === 0 ? null : { answers: replies, author: { kind: "agent", agentId: agent.id } });
    const made = changesMade(store, outcome, before);
    desk.noteWritten(agent.id, made.map(({ itemId, after }) => ({ itemId, revision: revisionOf(after) })));
    for (const { threadId } of answers) {
      const reply = store.threads.find(({ id }) => id === threadId)?.messages.at(-1);
      if (reply != null) desk.noteReplyChanges(reply.id, made);
      // Each thread answered is one assigned to this agent, as the desk checked.
      desk.answered(scope.id, threadId);
    }
    return [
      ...outcomeLines(store, fingerprints, outcome, codesBefore),
      ...(answers.length > 0
        ? [`Replied to ${answers.length === 1 ? "one thread, answering it" : `${answers.length} threads, answering them`}; your assignment to ${answers.length === 1 ? "it" : "them"} ended, and the spec owner reads the replies and resolves the threads.`]
        : []),
      ...(pointer == null ? [] : [pointOut(store, work, scope, pointer)]),
      "The spec owner signs these in Requireganizer; get_workflow_state shows what is signable.",
    ].join("\n");
  },
};

const reorderTool: AgentTool = {
  takesScope: true,
  makes: "write of items",
  description: {
    name: "reorder_items",
    description:
      "Put the items of one register that is not a closed stage in the order the page shows them, all or none. Name every item the register holds, by its fingerprint, once each, in the order you want, including a removed item that keeps its place until its removal is signed; get_items lists them. Reordering changes no item's fields, references, dependencies, version or signature, and needs no signature. Codes are positions, so a moved item may get another code, and with it another fingerprint: the reply names each item whose code changed, with the fingerprint it goes by now.",
    inputSchema: {
      type: "object",
      properties: {
        register: REGISTER_PROPERTY,
        order: {
          type: "array",
          items: { type: "string" },
          description: "The fingerprint of every item of the register, once each, in the order the page should show them.",
        },
      },
      required: ["register", "order"],
      additionalProperties: false,
    },
  },
  run: (args, { scope, fingerprints, work, agent }) => {
    const { store } = scope;
    const register = registerNamed(store, args.register);
    const problems = work.desk.writeProblems(agent.id, { scopeId: scope.id, registers: [register], closes: [], answers: [] }, work.labelOf);
    if (problems.length > 0) throw new UserFacingError(problems.join("\n"));
    const order = optionalStrings(args, "order", "reorder_items");
    if (order == null) throw new UserFacingError("order must be a list of fingerprints.");
    const outcome = store.reorderItems(register, order.map((fingerprint) => fingerprints.itemOf(fingerprint, "reorder_items").id));
    const label = store.registerLabel(register);
    if (!outcome.reordered) return `${label} is already in that order.`;
    return outcome.recoded.length === 0
      ? `Reordered ${label}. No codes moved.`
      : `Reordered ${label}. Codes moved: ${outcome.recoded.map(({ id, before }) => leftNamed(store, fingerprints, id, before)).join(", ")}.`;
  },
};

const replyTool: AgentTool = {
  takesScope: true,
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
        findings: FINDINGS_PROPERTY,
        choices: CHOICES_PROPERTY,
        proposal: PROPOSAL_PROPERTY,
        pointTo: POINTER_PROPERTY,
      },
      required: ["threadId", "text"],
      additionalProperties: false,
    },
  },
  run: (args, { scope, fingerprints, work, agent }) => {
    const { store } = scope;
    const threadId = stringArgument(args, "threadId");
    const names = new CallNames(fingerprints, [], "a reply sends no changes. Name an item that exists by its fingerprint, or add the item with write_items and give this reply in its answers.");
    const [text, notes, pointer] = parsedAll<[string, SentNotes, Pointer | null]>(names, [
      () => names.text(stringArgument(args, "text"), "The reply"),
      () => parseNotes(store, fingerprints, scope, args, "The reply"),
      () => parsePointer(fingerprints, args.pointTo, names),
    ]);
    const thread = store.threads.find(({ id }) => id === threadId);
    // Only the agent the thread is assigned to answers it, and only it gives findings; any other agent's message leaves it waiting.
    const answering = thread == null ? null : heldByCaller(scope, work, agent, thread);
    if ((notes.findings.length > 0 || notes.choices.length > 0 || notes.proposal != null) && answering == null) {
      throw new UserFacingError(`Thread ${threadId} is not assigned to you now, so you may add a message to it but give no findings, choices or proposal.`);
    }
    if (answering != null && thread != null) {
      const problems = notesProblems(store, thread, notes, new Set());
      if (problems.length > 0) throw new UserFacingError(problems.join("\n"));
    }
    store.answerThreads([{ threadId, text, annotations: replyAnnotation(markOwnWork(store, work.desk, agent.id, notes)) }], { kind: "agent", agentId: agent.id });
    if (answering != null) work.desk.answered(scope.id, threadId);
    else work.desk.agentMessaged({ scopeId: scope.id, threadId }, agent.id);
    return [
      answering == null ? "Replied. If the thread waits for an agent, it still does." : "Replied, answering the thread; your assignment to it ended, and the spec owner reads your reply.",
      ...(pointer == null ? [] : [pointOut(store, work, scope, pointer)]),
    ].join("\n");
  },
};

const createModuleTool: AgentTool = {
  makes: "module change",
  description: {
    name: "create_module",
    description:
      "Create a module the spec owner asked for, empty. The spec owner's page stays where it is; pass scope with the id this call gives to read and write it.",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string", minLength: 1, description: "The module's name, as the spec owner gave it." } },
      required: ["name"],
      additionalProperties: false,
    },
  },
  run: (args, { work }) => {
    const id = work.addModule!(stringArgument(args, "name"));
    return `Created the module. Pass scope: ${JSON.stringify(id)} to work on it; call get_workflow_state with it first.`;
  },
};

const reportCannotAnswerTool: AgentTool = {
  takesScope: false,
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
  run: (args, { work, assigned }) => {
    if (assigned == null) throw new UserFacingError("Pass the id get_workflow_state or the channel event gives with the thread you cannot answer.");
    const reason = stringArgument(args, "reason").trim();
    if (reason.length === 0) throw new UserFacingError("Say why you cannot answer the thread.");
    work.desk.endAssignment(assigned.holder.assignmentId, "failed", reason);
    return "Reported. Your assignment to the thread ended; it waits for the spec owner, who sees your reason with it until they assign it again.";
  },
};

const READ_TOOLS: readonly AgentTool[] = [workflowStateTool, registerRulesTool, itemsTool, threadTool, threadsTool];

/** The read tools other modules give, each working on the module or the product level a call names, as get_items does. */
function addedReadTools(set: ToolSet): AgentTool[] {
  return set.additions.flatMap(({ readTools = [] }) =>
    readTools.map((tool): AgentTool => ({
      description: tool.description,
      takesScope: true,
      makes: null,
      run: (args, call) => tool.run(call.scope.store, args, agentReading(call)),
    })),
  );
}

function toolsFor(set: ToolSet): AgentTool[] {
  return [...READ_TOOLS, ...addedReadTools(set), writeTool, reorderTool, replyTool, reportCannotAnswerTool, ...(set.addModule == null ? [] : [createModuleTool])];
}

function toolNamed(name: string, set: ToolSet): AgentTool {
  const tool = toolsFor(set).find(({ description }) => description.name === name);
  if (tool == null) throw new UserFacingError(`No tool named ${name} is available now.`);
  return tool;
}

/** The kind of change a call of the tool makes, as its step names it; null for a tool that only reads. */
export function agentToolChange(name: string, set: ToolSet): ChangeKind | null {
  return toolNamed(name, set).makes;
}

/**
 * The tools an agent works with. Signing and resolving threads stay with the
 * spec owner, so no tool does either.
 */
export function agentToolDescriptions(set: ToolSet): AgentToolDescription[] {
  return toolsFor(set).map(describedTool);
}

const SCOPE_PROPERTY = {
  type: "string",
  description: "The id of another module, or of the product level, to work on, as get_workflow_state gives it under otherScopes or a thread assigned to you gives it; the one the spec owner has open when left out. Working on it does not move the spec owner's page.",
};

/** A tool as it is listed: one that works on any module or the product level takes scope. */
function describedTool(tool: AgentTool): AgentToolDescription {
  if (!tool.takesScope) return tool.description;
  const schema = tool.description.inputSchema as { properties?: Record<string, unknown> };
  return { ...tool.description, inputSchema: { ...schema, properties: { ...schema.properties, scope: SCOPE_PROPERTY } } };
}

/**
 * The module or the product level a call works on: that of the assigned
 * thread it names, if it names one, else the one `scope` names by its id,
 * else the one the spec owner has open. Another is read or changed without
 * being shown.
 */
function scopeOfCall(tool: AgentTool, named: unknown, work: AgentWork, assigned: HeldThread | null): OpenScope {
  if (named != null && typeof named !== "string") throw new UserFacingError("scope must be the id of a module or of the product level.");
  if (assigned != null) {
    const held = work.desk.scope(assigned.scopeId);
    if (named != null && named !== held.id) throw new UserFacingError(`The thread this call is about is in ${scopeText(held)}, not in scope ${JSON.stringify(named)}.`);
    return held;
  }
  if (named == null || !tool.takesScope) return work.desk.scope(work.shownId);
  const found = work.desk.scopes().find(({ id }) => id === named);
  if (found == null) throw new UserFacingError(`There is no scope ${JSON.stringify(named)}. get_workflow_state gives each other module and the product level under otherScopes, by its id.`);
  return found;
}

/**
 * Run one tool for an agent, synchronously, so the host can take the call
 * as one change. Throws a message the agent can act on when the call fails.
 */
export function callAgentTool(name: string, args: Arguments, work: AgentWork, agent: CallingAgent): string {
  const tool = toolNamed(name, work);
  const assigned = assignedNamedBy(tool, args, work, agent);
  const { scope: named, ...rest } = args;
  const scope = scopeOfCall(tool, named, work, assigned);
  return tool.run(rest, { scope, fingerprints: new FingerprintIndex(work.desk.scopes(), scope.store), work, agent, assigned });
}
