import type { AgentToolDescription } from "agents/interface";
import type { AgentId } from "agents/record";
import type { CallingAgent } from "agents/registry";
import {
  type CascadesHost,
  type Choice,
  type Finding,
  type GivenReply,
  type MadeChange,
  type NoteBody,
  type NotedUnit,
  notedUnitId,
  type ParkedChangeNow,
  type PointedPlace,
  type Pointer,
  type RegisterAt,
  type RegisterWork,
  type ThreadPlace,
  type ItemSetTo,
  type UnitThen,
} from "cascades";
import type { ChangeKind } from "history";
import { UserFacingError } from "lib/errors";
import { isRecord } from "lib/json";
import type { Store } from "store";
import { newId } from "utilities";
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
  signableInOneAct,
  signerLabel,
  type Thread,
  type ThreadMessage,
  unitRestsOn,
  versionIn,
  waitsForSpecOwner,
} from "workflow";

import type { ThreadAsk } from "../annotations";
import type { Desk } from "../desk";
import { coveredText, DONE_RULE, type HeldThread, type OpenScope, PROPOSAL_RULE, reviewOfText, reviewProposes, reviewProposesAny, type ScopeName, scopeName, scopeText, threadAsks, WITHDRAW_RULE } from "../waiting";
import { CallNames } from "./callNames";
import { FINGERPRINT_LINK_RULE, FINGERPRINT_NAMING_RULE, FINGERPRINT_RULE, FingerprintIndex, type FoundItem } from "./fingerprintIndex";
import { MENTION_FORM_TEXT, replyRulesText } from "./replyRules";

type RecordContent = ItemContent;

/**
 * What agents work on: the open project's modules and its product level,
 * and the threads waiting for an agent. Nothing here moves the spec owner's
 * page.
 */
export interface AgentWork {
  /** The threads waiting for an agent and the agents that have them, and the modules and the product level they are in. */
  desk: Desk;
  /** Each thread's cascade. */
  cascades: CascadesHost;
  labelOf: (agentId: AgentId) => string;
  /** Name, in the step the change running now records, the units an agent pointed the spec owner to. */
  pointOut: (places: readonly PointedPlace[]) => void;
  /** Why an agent cannot take a thread on a register of a module or the product level; null when it can. */
  cannotTake: (agentId: AgentId, scopeId: string, register: string) => string | null;
  /** Add a module, leaving the spec owner's page where it is, and give its id; only while the project has modules. */
  addModule?: (name: string) => string;
  /** What other modules give agents through this interface. */
  additions: readonly AgentInterfaceAddition[];
}

/** What decides which tools agents have, whether a project is open or not. */
export type ToolSet = Pick<AgentWork, "desk" | "cascades" | "addModule" | "additions">;

/** How a tool another module gives reads the module or the product level a call works on, and the product level, null while the project has no modules, each named as agents name scopes, and every item named as agents name items. */
export interface AgentReading {
  scope: ScopeName;
  productLevel: ScopeName | null;
  fingerprints: FingerprintIndex;
  /** A module or the product level of the open project, by its id; null for one that is not open. */
  scopeNamed(id: string): ScopeName | null;
}

function agentReading({ scope, fingerprints, work }: ToolCall): AgentReading {
  const productLevel = work.desk.productLevel();
  const scopeNamed = (id: string) => {
    const found = work.desk.scopes().find((open) => open.id === id);
    return found == null ? null : scopeName(found);
  };
  return { scope: scopeName(scope), productLevel: productLevel == null ? null : scopeName(productLevel), fingerprints, scopeNamed };
}

/** A read tool another module gives agents. It works on the module or the product level a call names, as get_items does. */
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

/** One call of a tool that works on no module or product level: the calling agent, and the assignment of a thread to it that the call is about, if any. */
interface ScopelessCall {
  work: AgentWork;
  agent: CallingAgent;
  assigned: HeldThread | null;
}

/** One call of a tool: the module or the product level it works on, the items of the project as agents name them, the calling agent, and the assignment of a thread to it that the call is about, if any. */
interface ToolCall extends ScopelessCall {
  scope: OpenScope;
  fingerprints: FingerprintIndex;
}

interface ToolBasics {
  description: AgentToolDescription;
  /**
   * The argument naming, by its id, the assignment of a thread to the
   * calling agent that this call is about. The call then works on that
   * thread's module or product level.
   */
  assigned?: { argument: string };
  /**
   * The argument naming, by its id, the thread this call is about. The call
   * then works on that thread's module or product level, and takes no scope.
   */
  thread?: { argument: string };
  /** The kind of change a call makes, as its step names it; null for a tool that only reads. */
  makes: ChangeKind | null;
}

/** A tool that works on one module or the product level: the one `scope` names, or that of the thread the call or an assignment names; the schema of one that names no thread gets the property. */
interface ScopedTool extends ToolBasics {
  takesScope: true;
  run(args: Arguments, call: ToolCall): string;
  /** The answer to a call that names neither; without it, such a call is refused. */
  runWithoutScope?(args: Arguments, call: ScopelessCall): string;
}

/** A tool that works on no module or product level. */
interface ScopelessTool extends ToolBasics {
  takesScope: false;
  run(args: Arguments, call: ScopelessCall): ToolAnswer;
}

type AgentTool = ScopedTool | ScopelessTool;

/** What a tool answers: its text, its text with the addresses of the images it shows, or a part of a text file. */
export type ToolAnswer = string | { text: string; images: readonly string[] } | { textFile: TextFilePart };

/** A text file by its address, and the part of it to read: the character it starts at, counted from 0, and how many it has. */
export interface TextFilePart {
  address: string;
  from: number;
  characters: number;
}

function stringArgument(args: Arguments, name: string): string {
  const value = args[name];
  if (typeof value !== "string") throw new UserFacingError(`${name} must be a string.`);
  return value;
}

/** A whole number an agent sent, within its range; `otherwise` when left out. */
function wholeNumberArgument(args: Arguments, name: string, otherwise: number, least: number, most: number): number {
  const value = args[name] ?? otherwise;
  if (typeof value === "number" && Number.isInteger(value) && value >= least && value <= most) return value;
  throw new UserFacingError(`${name} must be a whole number, ${most === Infinity ? `${least} or more` : `from ${least} to ${most}`}.`);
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

/** How the calling agent reads threads: whom each waits for, who wrote each message, what each asks, and its cascade; each thread read is noted. */
interface ThreadReading {
  status(thread: Thread): string;
  /** An agent, by its id, as the spec owner reads it. */
  labelOf(agentId: AgentId): string;
  author(message: ThreadMessage): string;
  /** What the thread asks now. */
  asks(thread: Thread): ThreadAsk;
  /** Each thread's cascade. */
  cascades: CascadesHost;
  /** The open project's modules and its product level. */
  scopes: readonly OpenScope[];
  /** The thread's place, in the module or the product level read. */
  place(thread: Thread): ThreadPlace;
  read(thread: Thread): void;
}

/** The scope a noted unit is read in: for a coverage or an impact, the scope that holds its item, the one a call works on or another; for an item, the one a call works on, which finds an item of any scope; null once it is gone. */
function holderOf(store: Store, noted: Pick<NotedUnit, "itemId" | "unit">): Scope | null {
  if (noted.unit == null) return store;
  return store.holderOf(noted.itemId)?.scope ?? null;
}

/** How an agent reads the unit a note is on, named, and whether it changed since the note was given. */
function notedView(cascades: CascadesHost, fingerprints: FingerprintIndex, noted: NotedUnit): Record<string, unknown> {
  return { ...unitView(fingerprints, notedUnitId(noted)), ...(cascades.desk.changedSince(noted) ? { changedSince: true } : {}) };
}

/** What a thread asks, as an agent reads it, while it asks for more than an answer to the spec owner's message; for a review, `units` are the units it asks to have checked, `scope` what to read them in. */
function asksText(store: Store, thread: Thread, ask: ThreadAsk, fingerprints: FingerprintIndex, scopes: readonly OpenScope[]): Record<string, unknown> | null {
  switch (ask.kind) {
    case "message":
      return null;
    case "update":
      return { asks: "the update of the register: reply in the thread once the register is updated" };
    case "review": {
      const { covers } = ask;
      const of = reviewOfText(ask, covers == null ? null : coveredText(scopes, covers));
      const reviewed = covers == null ? null : scopes.find(({ id }) => id === covers.scopeId);
      const proposes = covers == null ? reviewProposes(store, thread.register) : reviewed != null && reviewProposesAny(reviewed.store, covers.registers);
      const answer = `answer with a Review answer${proposes ? `. ${PROPOSAL_RULE}` : ", giving a finding for each unit that breaks a published rule that applies to it."} ${WITHDRAW_RULE}`;
      // What was asked to be reviewed and is of a module archived since is no work of the thread.
      const units = (ask.units ?? covers?.units)?.filter((unitId) => store.findLinked(parseUnitId(unitId).itemId)?.takesPart !== false) ?? null;
      return {
        asks: `${of}: ${answer}`,
        ...(covers == null ? {} : { scope: covers.scopeId, registers: covers.registers }),
        ...(units == null ? {} : { units: units.map((unitId) => unitView(fingerprints, unitId)) }),
      };
    }
    case "unpark":
      return { asks: "unparking the thread: read its parked changes with get_parked_changes, then unpark it with unpark_thread" };
  }
}

/**
 * A thread's cascade as an agent reads it: each item changed for it, each
 * finding, choice and pointer open in it with the id that withdraws it,
 * findings that share a rule and how it is broken shown as one naming each of
 * their units, each unit it proposes, the registers with work now, at its
 * front and off it, each with what is left to do there, whether it is
 * parked, and the requests to park made in it.
 */
function cascadeView(reading: ThreadReading, fingerprints: FingerprintIndex, thread: Thread): Record<string, unknown> {
  const { cascades } = reading;
  const place = reading.place(thread);
  const changed = cascades.desk.changedOf(place);
  const findings = new Map<string, { rule: string; how: string; units: Record<string, unknown>[] }>();
  const choices: Record<string, unknown>[] = [];
  const pointers: Record<string, unknown>[] = [];
  for (const { id, agentId, body } of cascades.desk.openNotes(place)) {
    const by = reading.labelOf(agentId);
    switch (body.kind) {
      case "finding": {
        const key = JSON.stringify([body.rule, body.how]);
        const group = findings.get(key) ?? { rule: body.rule, how: fingerprints.readText(body.how), units: [] };
        group.units.push({ id, by, ...notedView(cascades, fingerprints, body) });
        findings.set(key, group);
        break;
      }
      case "choice":
        choices.push({ id, by, ...notedView(cascades, fingerprints, body), choice: fingerprints.readText(body.choice) });
        break;
      case "pointer":
        pointers.push({ id, by, text: body.text, units: body.places.map(({ unitId }) => unitView(fingerprints, unitId)) });
        break;
    }
  }
  const proposed = cascades.desk.proposed(place);
  const { front, offFront } = cascades.desk.work(place);
  const left = ({ scopeId, register, outOfDate, uncovered, notes }: RegisterWork): Record<string, unknown> => {
    const toAddress = notes.flatMap(({ id, answered }) => (answered ? [] : [id]));
    return {
      scope: scopeId,
      register,
      ...(outOfDate.length === 0 ? {} : { outOfDate: outOfDate.map((itemId) => fingerprints.nameOf(itemId)) }),
      ...(uncovered.length === 0 ? {} : { notCovered: uncovered.map((itemId) => fingerprints.nameOf(itemId)) }),
      ...(toAddress.length === 0 ? {} : { toAddress }),
    };
  };
  const parked = cascades.isParked(place);
  const requests = cascades.desk.cascade(place).parkRequests.map(({ threads, decided }) => ({ threads: threads.map(({ threadId }) => threadId), decided: decided?.how ?? "waiting for the spec owner" }));
  return {
    ...(changed.length === 0 ? {} : { changed: changed.map(({ itemId }) => unitView(fingerprints, itemId)) }),
    ...(findings.size === 0 ? {} : { findings: [...findings.values()] }),
    ...(choices.length === 0 ? {} : { choices }),
    ...(pointers.length === 0 ? {} : { pointers }),
    ...(proposed.length === 0 ? {} : { proposed: proposed.map(({ unitId }) => unitView(fingerprints, unitId)) }),
    ...(front.length === 0 ? {} : { front: front.map((line) => ({ ...left(line), state: line.state })) }),
    ...(offFront.length === 0 ? {} : { offFront: offFront.map(left) }),
    ...(parked ? { parked: true } : {}),
    ...(requests.length === 0 ? {} : { parkRequests: requests }),
  };
}

function threadView(store: Store, fingerprints: FingerprintIndex, thread: Thread, reading: ThreadReading): Record<string, unknown> {
  reading.read(thread);
  const asks = asksText(store, thread, reading.asks(thread), fingerprints, reading.scopes);
  const cascade = cascadeView(reading, fingerprints, thread);
  const reviewAnswers = new Set(reading.cascades.desk.reviewAnswerIds(reading.place(thread)));
  return {
    threadId: thread.id,
    ...threadUnit(fingerprints, thread),
    register: thread.register,
    ...(asks ?? {}),
    status: reading.status(thread),
    messages: thread.messages.map((message) => ({
      from: reading.author(message),
      at: message.at,
      text: fingerprints.readText(message.text),
      ...(message.withChanges ? { withChanges: message.withChanges } : {}),
      ...(reviewAnswers.has(message.id) ? { reviewAnswer: true } : {}),
    })),
    ...(Object.keys(cascade).length === 0 ? {} : { cascade }),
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
        return { label, entry, action: "add", id: newId() };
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

/** What a noted unit is now, as a note records it: an item's revision, or what a signature on a coverage or an impact covers; null once it is gone. */
type RevisionNow = (noted: Pick<NotedUnit, "itemId" | "unit">) => string | null;

/** What an agent's reply gives besides its text: whether it is a Review answer, its findings, the choices it names, and the ids of the open notes it withdraws. */
interface SentNotes {
  answer: "review" | null;
  findings: Finding[];
  choices: Choice[];
  withdraw: string[];
}

/** The reply an agent sends with a write, with what it gives besides its text. */
type SentReply = { text: string } & SentNotes;

/** The reply an agent sends with a write, its marked mentions tied to the items their fingerprints name; null for none. The store checks the rest of the reply, as it checks every message. */
function parseWriteReply(fingerprints: FingerprintIndex, value: unknown, names: CallNames, revisionNow: RevisionNow): SentReply | null {
  if (value == null) return null;
  if (!isRecord(value) || typeof value.text !== "string") throw new UserFacingError("reply must be an object with the text the spec owner reads, and what it answers, finds, names and withdraws.");
  const label = "The reply";
  return { text: names.text(value.text, label), ...parseNotes(fingerprints, names, value, label, revisionNow) };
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

/**
 * What a reply gives besides its text: whether it is a Review answer;
 * findings, each naming a unit of any module or the product
 * level, a published rule that applies to it and how the unit breaks it;
 * choices, each naming a unit and what the choice is; and the ids of open
 * notes it withdraws. Throws every problem at once, so the call changes
 * nothing.
 */
function parseNotes(fingerprints: FingerprintIndex, names: CallNames, value: { answer?: unknown; findings?: unknown; choices?: unknown; withdraw?: unknown }, label: string, revisionNow: RevisionNow): SentNotes {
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
  const answer = value.answer === "review" ? value.answer : null;
  if (value.answer != null && answer == null) problems.push(`${label}: answer must be "review", for a Review answer, or left out.`);
  // A finding names one rule and how it is broken, and every unit that breaks it that way; each unit keeps a finding of its own.
  const findings = each(value.findings, "findings", "{ units: [{ item, unit, stage }], rule, how }", (entry, named): Finding[] => {
    if (!Array.isArray(entry.units) || entry.units.length === 0) throw new UserFacingError(`${named} names no unit. Give units, each { item, unit, stage }.`);
    const rule = typeof entry.rule === "string" ? entry.rule.trim() : "";
    const how = typeof entry.how === "string" ? entry.how.trim() : "";
    if (how.length === 0) throw new UserFacingError(`${named}: say how its units break the rule.`);
    // Its marked mentions are tied to the items they name, as a reply's are.
    const kept = names.text(how, `${named}, how`);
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
      return { ...noted, revision: revisionNow(noted)!, rule, how: kept };
    });
  }).flat();
  const choices = each(value.choices, "choices", "{ item, unit, stage, choice }", (entry, named): Choice => {
    const { noted } = parseNotedUnit(fingerprints, entry, named);
    const choice = typeof entry.choice === "string" ? entry.choice.trim() : "";
    if (choice.length === 0) throw new UserFacingError(`${named}: say what the choice is.`);
    return { ...noted, revision: revisionNow(noted)!, choice: names.text(choice, `${named}, choice`) };
  });
  const withdraw = value.withdraw == null ? [] : Array.isArray(value.withdraw) && value.withdraw.every((id) => typeof id === "string") ? [...new Set(value.withdraw as string[])] : null;
  if (withdraw == null) problems.push(`${label}: withdraw must be a list of the ids get_thread gives open findings, choices and pointers.`);
  if (problems.length > 0) throw new UserFacingError(problems.join("\n"));
  return { answer, findings, choices, withdraw: withdraw ?? [] };
}

/**
 * The units an agent's changes for a thread touch: each item it added,
 * changed or removed for the thread since the thread was last assigned to
 * it, or at any time where that time is not known, the changes this call
 * makes included, and each coverage or impact a signature on which would
 * cover such an item, in the module or the product level the thread is in.
 */
function touchedFor(store: Store, cascades: CascadesHost, place: ThreadPlace, agentId: AgentId, since: string | null, changes: readonly ItemChange[]): Set<string> {
  const earlier = cascades.desk
    .cascade(place)
    .writes.filter(({ by, at }) => by.kind === "agent" && by.agentId === agentId && (since == null || at >= since))
    .flatMap((write) => write.changes.map(({ itemId }) => itemId));
  const items = new Set([...earlier, ...changes.flatMap((change) => (change.type === "add" ? [change.id] : [change.item]))]);
  const touched = new Set(items);
  if (items.size === 0) return touched;
  for (const register of store.workflow.registerIds) {
    for (const unit of store.registerUnits(register)) {
      if (unit.kind === "item") continue;
      if (items.has(unit.itemId) || (unit.kind === "coverage" && unit.referencing.some((id) => items.has(id)))) touched.add(unit.unitId);
    }
  }
  return touched;
}

/**
 * Of the units a Review answer checks, those it may propose: each the
 * agent's changes for the thread do not touch that can be signed in a set,
 * as things are or once the others it may propose are signed in the same
 * act, whether they rest on each other in a chain or in a cycle; in the
 * order that act signs them, each after those it rests on.
 */
function signableTogether(desk: Desk, checked: readonly string[], touched: ReadonlySet<string>): { unitId: string; holder: Store }[] {
  const candidates = checked.flatMap((unitId) => {
    const holder = touched.has(unitId) ? null : (desk.holderOfUnit(unitId)?.store ?? null);
    return holder == null ? [] : [{ unitId, holder }];
  });
  return signableInOneAct(
    candidates,
    ({ unitId, holder }, signedFirst) => holder.signableInSet(unitId, signedFirst),
    ({ unitId, holder }) => unitRestsOn(holder, unitId),
  );
}

/**
 * Check what the reply of the agent that has a thread gives besides its
 * text: a Review answer only while the thread asks for a review; choices
 * only in a Review answer, each on a proposable unit: one the review asks for
 * that can be signed in a set; no finding or choice on a unit the agent's
 * changes for the thread touch; and only open notes withdrawn.
 */
function notesProblems(store: Store, desk: Desk, thread: Thread, ask: ThreadAsk, checked: readonly string[], withdrawable: ReadonlySet<string>, notes: SentNotes, touched: ReadonlySet<string>): string[] {
  const problems: string[] = [];
  const label = (unitId: string) => store.unitLabel(unitId);
  if (notes.answer === "review" && ask.kind !== "review") problems.push(`Thread ${thread.id} asks for no review now, so the reply is no Review answer.`);
  const reviewAnswer = notes.answer === "review" && ask.kind === "review";
  if (notes.choices.length > 0 && !reviewAnswer) problems.push("Only a Review answer gives choices; this reply gives none.");
  for (const unitId of [...notes.findings, ...notes.choices].map(notedUnitId)) {
    if (touched.has(unitId)) problems.push(`${label(unitId)} is changed by your changes for this thread, so the reply gives no finding or choice on it.`);
  }
  if (reviewAnswer && notes.choices.length > 0) {
    const proposable = new Set(signableTogether(desk, checked, touched).map(({ unitId }) => unitId));
    for (const choice of notes.choices) {
      const unitId = notedUnitId(choice);
      if (!touched.has(unitId) && !proposable.has(unitId)) problems.push(`${label(unitId)} is not proposable, so no choice is named on it: a choice goes only on a unit this review is of, as asks in get_thread says, that can be signed in a set, as things are or once the other such units are signed.`);
    }
  }
  for (const id of notes.withdraw) {
    if (!withdrawable.has(id)) problems.push(`${id} names nothing you gave that is open in thread ${thread.id}, so it is not withdrawn. get_thread gives the id of each open finding, choice and pointer.`);
  }
  return problems;
}

/** The ids of the findings, choices and pointers an agent gave that are open in a thread, which it may withdraw. */
function withdrawableBy(work: AgentWork, place: ThreadPlace, agentId: AgentId): Set<string> {
  return new Set(work.cascades.desk.openNotes(place).flatMap(({ id, agentId: gaveIt }) => (gaveIt === agentId ? [id] : [])));
}

/** A unit a Review answer checked, as it was when the agent was given the review. */
type CheckedUnit = NonNullable<GivenReply["reviewAnswer"]>["checked"][number];

/**
 * What a reply that is a Review answer records: every unit the Review request
 * it answers gave the agent to check that is still there, as it was then, since
 * the agent may have read nothing newer, each marked when the agent's
 * changes for the thread touch it, which the answer then does not propose, and
 * when the agent took part in it. What the thread proposes is worked out
 * from them each time it is read.
 */
function reviewAnswerFor(work: AgentWork, agentId: AgentId, place: ThreadPlace, reviewed: readonly UnitThen[], touched: ReadonlySet<string>): GivenReply["reviewAnswer"] {
  return {
    checked: reviewed.flatMap(({ unitId, covers }): CheckedUnit[] => {
      if (work.cascades.desk.coversNow(unitId) == null) return [];
      const holder = work.desk.holderOfUnit(unitId)?.store ?? null;
      return [
        {
          unitId,
          covers,
          ...(touched.has(unitId) ? { touched: true as const } : {}),
          ...(holder != null && work.desk.tookPartIn(agentId, holder, unitId) ? { ownWork: true as const } : {}),
        },
      ];
    }),
  };
}

/** The units the agent that has a thread asking for a review was given to check, each as it was then; none while the thread asks for no review. */
function reviewedFor(work: AgentWork, place: ThreadPlace): UnitThen[] {
  const request = work.desk.openReviewRequest(place);
  return request == null ? [] : work.cascades.desk.reviewAsked(place, request);
}

/** The notes a reply or a write gives, as its thread's cascade keeps them: each finding and choice marked when the agent giving it has taken part in its unit now, and the pointer. */
function notesGiven(store: Store, desk: Desk, agentId: AgentId, notes: Pick<SentNotes, "findings" | "choices">, pointer: Pointer | null): NoteBody[] {
  const own = (noted: Pick<NotedUnit, "itemId" | "unit">) => {
    const holder = holderOf(store, noted);
    return holder != null && desk.tookPartIn(agentId, holder, notedUnitId(noted)) ? { ownWork: true as const } : {};
  };
  return [
    ...notes.findings.map((finding): NoteBody => ({ kind: "finding", ...finding, ...own(finding) })),
    ...notes.choices.map((choice): NoteBody => ({ kind: "choice", ...choice, ...own(choice) })),
    ...(pointer == null ? [] : [{ kind: "pointer" as const, ...pointer }]),
  ];
}

const NOTED_UNIT_PROPERTIES = {
  item: { type: "string", description: "The item's fingerprint, as a tool gives it, of any module or the product level." },
  unit: { type: "string", enum: ["item", "coverage", "impact"], description: "The item itself, the default, or its coverage or impact in stage." },
  stage: { type: "string", description: "For a coverage or an impact: the stage that holds it." },
};

/** How a finding's or a choice's text names items, as a reply's text does. */
const NOTE_MENTIONS = "Mark each item it names as a reply's text marks it: [CODE](item:FINGERPRINT), or [](change:N) for an item the write adds; the spec owner sees each as the item, with a preview and a way to open it. A wrong mark refuses the whole call and changes nothing.";

const FINDINGS_PROPERTY = {
  type: "array",
  description:
    "Only from the agent the thread is assigned to: what the reply finds wrong, each finding naming one published rule, how it is broken, and every unit of any module or the product level that breaks it that way, so that units broken the same way share one finding. The rule applies to each unit: for an item, a rule of its kind; for a coverage or an impact, a rule of the kind of its stage's items. The spec owner sees the findings counted with the reply, and each on its unit while the unit is unchanged. A finding that names no unit, no such rule, or not how its units break it, or that is on a unit the reply's own changes touch, refuses the whole call and changes nothing.",
  items: {
    type: "object",
    properties: {
      units: { type: "array", minItems: 1, items: { type: "object", properties: NOTED_UNIT_PROPERTIES, required: ["item"], additionalProperties: false }, description: "Every unit that breaks the rule this way." },
      rule: { type: "string", minLength: 1, description: "The rule they break, exactly as get_register_rules publishes it among a kind's rules or the shared rules." },
      how: { type: "string", minLength: 1, description: `How they break the rule. ${NOTE_MENTIONS}` },
    },
    required: ["units", "rule", "how"],
    additionalProperties: false,
  },
};

const CHOICES_PROPERTY = {
  type: "array",
  description: `Only in a Review answer: for each proposable unit (a unit this review is of, as asks in get_thread says, that your changes for the thread do not touch and that can be signed in a set, as things are or once the other such units are signed) that makes a choice the items it rests on leave open to more than one reasonable answer, that choice, which leaves the unit out of the proposal. The spec owner sees it on the unit while the unit is unchanged. ${PROPOSAL_RULE}`,
  items: {
    type: "object",
    properties: { ...NOTED_UNIT_PROPERTIES, choice: { type: "string", minLength: 1, description: `The choice the unit makes, which is the spec owner's to decide. ${NOTE_MENTIONS}` } },
    required: ["item", "choice"],
    additionalProperties: false,
  },
};

/** The longest text a pointer may give with what it names. */
const POINTER_TEXT_LIMIT = 80;

/** What a pointer names, before the write it comes with runs: a unit of any module or the product level, or an item the write adds by its change. */
type PointerTarget =
  | { kind: "unit"; place: PointedPlace }
  | { kind: "added"; itemId: string };

interface SentPointer {
  targets: PointerTarget[];
  text: string;
}

const POINTER_PROPERTY = {
  type: "object",
  description: `A set of items, coverages and impacts, of any module or the product level, to point the spec owner to, with one text saying why the set needs them. It joins the thread's cascade, open until you withdraw it, the spec owner dismisses it or the thread is resolved, and the spec owner goes to each of its units while going through the cascade; nothing moves their focus. Name each by item, the item's fingerprint, with unit and stage for its coverage or impact; or, for an item this write adds, by change instead of item. A member that names nothing, or a change that adds no item, or a text missing or longer than ${POINTER_TEXT_LIMIT} characters, refuses the whole call and changes nothing.`,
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
function parsePointer(fingerprints: FingerprintIndex, value: unknown, names: CallNames): SentPointer | null {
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

/** What a pointer names once its write ran, as its thread's cascade keeps it. */
function pointedTo(store: Store, scope: OpenScope, pointer: SentPointer): Pointer {
  const places = pointer.targets.map((target): PointedPlace =>
    target.kind === "unit" ? target.place : { scopeId: scope.id, register: store.locate(target.itemId)!.register, unitId: target.itemId },
  );
  return { places, text: pointer.text };
}

/** The line a call's answer tells an agent the registers it marked done with; none for none. */
function doneLines(done: readonly RegisterAt[]): string[] {
  return done.length === 0 ? [] : [`Marked done for this thread's cascade: ${done.map(({ scopeId, register }) => `${register} of ${scopeId}`).join(", ")}.`];
}

/** The line a Review answer's result tells the agent what it proposed with: each unit the thread proposes by the answer given in this message, by its item's code and fingerprint. */
function proposedLine(work: AgentWork, fingerprints: FingerprintIndex, place: ThreadPlace, messageId: string | null): string {
  const named = work.cascades.desk.proposed(place).flatMap(({ unitId, answer }) => {
    if (answer.messageId !== messageId) return [];
    const address = parseUnitId(unitId);
    const { shownAs, fingerprint } = fingerprints.nameOf(address.itemId);
    const item = `${shownAs} (fingerprint ${fingerprint})`;
    return [address.kind === "item" ? item : `the ${address.kind} of ${item} in ${address.stage}`];
  });
  return named.length === 0 ? "Your Review answer proposed nothing to the spec owner to sign." : `Your Review answer proposed to the spec owner to sign: ${named.join(", ")}.`;
}

/** The line a call's answer tells an agent its pointer with. */
function pointerLine(store: Store, pointer: Pointer): string {
  return `The spec owner is led to ${pointer.places.map(({ unitId }) => (store.unitState(unitId) == null ? "a unit of another module" : store.unitLabel(unitId))).join(", ")} through the thread's cascade.`;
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
    asks: (thread) => threadAsks(thread, work.desk.reviewAnswersOf({ scopeId: scope.id, threadId: thread.id }), work.desk.cancelledReviewsOf({ scopeId: scope.id, threadId: thread.id })),
    cascades: work.cascades,
    scopes: work.desk.scopes(),
    place: (thread) => ({ scopeId: scope.id, threadId: thread.id }),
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
function changesMade(store: Store, outcome: ChangeOutcome, before: ReadonlyMap<string, { kind: string; version: ItemVersion }>): MadeChange[] {
  const now = (itemId: string): MadeChange => {
    const linked = store.findLinked(itemId)!;
    return { itemId, kind: linked.kind, before: before.get(itemId)?.version ?? null, after: linked.version };
  };
  const removed = (itemId: string): MadeChange => {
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
      "Get the workflow state of the module or the product level scope names. Called with no scope, it reads none and lists the modules and the product level under scopes, each by the id to pass as scope, a module with its name too. It says whether every register is complete, and for each register its registerKind (stage, or another register kind, which is never closed), for a stage whether it is open (every stage it builds on is complete) or closed: a closed stage takes no new thread, and no write or signature made outside a thread, while a thread already open in it takes messages at any time, and writes made for a thread are taken there as long as everything the thread's cascade holds in the stages it builds on is signed, its progress (empty, in progress, complete), how many of its items, coverages and impacts are approved out of how many, what in it is signable, whether its items, and whether its coverages and impacts, can be signed in a set (signedInSet), and its open threads. Its open threads include those on the register itself. threadsAssignedToYou lists the threads of what you read that the spec owner assigned to you, each with the id of its assignment, which you pass back, its thread and what it asks: an answer to the spec owner's message, the update of the thread's register, a review, or unparking the thread. scope names what it reads, and otherScopes each other module and the product level, each by the id to pass as scope, a module with its name too. Each item it names comes with its code and its fingerprint.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  takesScope: true,
  runWithoutScope: (_args, { work }) => JSON.stringify({ scopes: work.desk.scopes().map(scopeName) }),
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
        ...(asksText(store, thread, reading.asks(thread), fingerprints, reading.scopes) ?? { asks: "an answer to the spec owner's message" }),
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
    ...(field.type === "text" && field.plain === true ? { plain: true } : {}),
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
      "Read the published rules of each kind of item one register holds, the same the spec owner reads and signs against, and the shared rules every kind follows. For each kind: the question its items answer, which decides what belongs in an item of it; its own rules; its code and fields; the kinds of the stages it builds on whose coverage its items give; what it must reference: for each entry, at least one item of any of its kinds, and with when only an item whose field holds that option, such as a requirement whose type is constraint; the kinds it never references; the single items it counts as referencing or depending on without listing them; an example of its fields where the shape is not plain; and examples: one item of the kind, then items of other kinds, or wrong items of the same kind, that could pass for one, each with why it is not. Each field has a type: text; choice, one of its options; flag, true or false; texts, a list of texts; items, a list of fingerprints of items of the kind it chooses, or one fingerprint, never a list, when single, which count as the item's references when that kind is in a stage this stage builds on, or as its dependencies when it is in this register or in a register whose items this register's items may depend on, and are never listed again in references or dependencies; module, the id of one module of the product, as get_workflow_state gives it; record, an object of its own fields, or null for none; one of, an object holding exactly one of its alternatives under that alternative's name, or null for none; records, a list of such objects, one per entry. A field with shownAfter holds only what follows those words. A text field with plain holds plain words and no marked mention. A refused write names the field by its place, such as \"AT-01, Then step 2: Comparison\". Read them before writing a register.",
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
      `List one register's items in the order the page shows them: each with its code and fingerprint, kind, whether it is approved and if not why, its text as the spec owner reads it, its fields, its references and dependencies, what makes it out of date, which items it makes out of date, who signed it, what its last signature covered where that differs from it now (sinceSigned), and its open thread; each item it names, in an items field, a link or a marked mention, by its code and fingerprint. Read without items to also get the register's coverages and impacts. Pass items, as fingerprints, to read only those. ${FINGERPRINT_RULE}`,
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
  thread: { argument: "threadId" },
  makes: null,
  description: {
    name: "get_thread",
    description:
      "Read one thread, open or resolved: whom it waits for; what it is on, a unit or the register itself; what it asks now (asks), for a thread asking for more than an answer: its register's update, a review, with the units it asks for under units, and for a review in a thread with changes the module or the product level they are in under scope and their registers under registers, or unparking it; every message, with who wrote it, when, and reviewAnswer where it is a Review answer; its cascade (cascade): the items changed for it, each open finding, choice and pointer with its id, which withdraw takes, and the agent that gave it (by), a finding or choice with whether its unit changed since, the units it proposes, its front (front): each register where its work can be done now, by scope and register, with whose turn it is there (state): \"needs addressing\", an agent's, for findings and choices open there, \"needs update\", an agent's, for anything else, \"ready for review\", a reviewer's, or \"ready to sign\", the spec owner's, and what is left to do there as things are now, leaving out what a done in the thread already answered: the items out of date (outOfDate), the items of an earlier stage nothing there covers yet (notCovered), and the ids of the findings and choices to address (toAddress); a message asking you to update a register gives only how many there are; each register off its front with findings or choices to address now (offFront), by scope and register, with their ids (toAddress); whether it is parked, and the requests to park made in it; for an item, the item as get_items gives it; for a removed unit, what it said when it was removed (removedUnitText), by which a reply names it. A marked mention in a message reads [CODE](item:FINGERPRINT), by the item's code and fingerprint now, or by what the item said once it is gone; any other code in a message is plain text. An image in a message reads [NAME](image:ADDRESS): see it with get_images before you answer the message. A text file in a message reads [NAME](textfile:ADDRESS): read it with get_text_file, or the parts of it that matter. A channel event about a thread assigned to you names the thread.",
    inputSchema: {
      type: "object",
      properties: { threadId: { type: "string", description: "The thread to read." } },
      required: ["threadId"],
      additionalProperties: false,
    },
  },
  run: (args, { scope, fingerprints, work, agent }) => {
    const thread = threadOfScope(scope, stringArgument(args, "threadId"));
    return JSON.stringify(threadWithUnit(scope.store, fingerprints, thread, readingOf(scope, work, agent)));
  },
};

/** How many images one call shows at most: each may be `MAX_IMAGE_SIZE` large, and a Durable Object holds an answer whole. */
const MOST_IMAGES = 5;

const imagesTool: AgentTool = {
  takesScope: false,
  makes: null,
  description: {
    name: "get_images",
    description: `See images that thread messages name, such as the spec owner's screenshots. A message names an image as [NAME](image:ADDRESS), as get_thread gives it. The images come in the order you pass their addresses, at most ${MOST_IMAGES} in a call.`,
    inputSchema: {
      type: "object",
      properties: { images: { type: "array", items: { type: "string" }, minItems: 1, maxItems: MOST_IMAGES, description: "The address of each image to see: what a message gives after image:." } },
      required: ["images"],
      additionalProperties: false,
    },
  },
  run: ({ images }) => {
    if (!isStringList(images) || images.length === 0) throw new UserFacingError("images must be a list of the addresses messages give after image:.");
    if (images.length > MOST_IMAGES) throw new UserFacingError(`One call shows at most ${MOST_IMAGES} images. See the others with another call.`);
    return { text: `The images, in order: ${images.join(", ")}.`, images };
  },
};

/** How many characters of a text file one call gives when it does not say: enough to see what the file is. */
const USUAL_CHARACTERS = 4_000;

/** How many characters of a text file one call can ask for. */
const MOST_CHARACTERS = 30_000;

const textFileTool: AgentTool = {
  takesScope: false,
  makes: null,
  description: {
    name: "get_text_file",
    description: `Read a text file that a thread message names, such as a log. A message names one as [NAME](textfile:ADDRESS), as get_thread gives it. The answer gives the length of the file in characters and a part of its text; while more follows, next is what to pass as from to go on. Called with the file alone, it gives the first ${USUAL_CHARACTERS} characters: see from them and the length what the file is, then read on in larger parts, or only the part that matters, such as the end of a log, with a from near the length. Where link is given, the whole file can be downloaded from it for a few minutes, such as to search a long one.`,
    inputSchema: {
      type: "object",
      properties: {
        file: { type: "string", description: "The address of the file: what a message gives after textfile:." },
        from: { type: "integer", minimum: 0, description: "The character to read from, counted from 0; the start of the file when left out." },
        characters: { type: "integer", minimum: 1, maximum: MOST_CHARACTERS, description: `How many characters to read; ${USUAL_CHARACTERS} when left out.` },
      },
      required: ["file"],
      additionalProperties: false,
    },
  },
  run: (args) => ({
    textFile: {
      address: stringArgument(args, "file"),
      from: wholeNumberArgument(args, "from", 0, 0, Infinity),
      characters: wholeNumberArgument(args, "characters", USUAL_CHARACTERS, 1, MOST_CHARACTERS),
    },
  }),
};

/** What get_text_file answers for a file's text and, for an agent that can download it, a link to it. */
export function textFileAnswer(text: string, { from, characters }: TextFilePart, link: string | null): string {
  if (from >= text.length) throw new UserFacingError(`The file has ${text.length} characters. Pass a smaller from.`);
  let end = Math.min(text.length, from + characters);
  // Never between the two halves of one character, such as an emoji: the part takes it whole.
  if (/^[\uD800-\uDBFF][\uDC00-\uDFFF]$/.test(text.slice(end - 1, end + 1))) end += 1;
  return JSON.stringify({ length: text.length, ...(end < text.length ? { next: end } : {}), ...(link == null ? {} : { link }), text: text.slice(from, end) });
}

const threadsTool: AgentTool = {
  takesScope: true,
  makes: null,
  description: {
    name: "get_threads",
    description:
      "Read every thread of the module or the product level, open and resolved, with all their messages, what each asks, and its cascade, and, for an item, the item as get_items gives it, oldest first; pass a register to read only its threads, including those on the register itself and those whose unit was removed. Messages read as in get_thread.",
    inputSchema: { type: "object", properties: { register: REGISTER_PROPERTY }, additionalProperties: false },
  },
  run: (args, { scope, fingerprints, work, agent }) => {
    const { store } = scope;
    const threads = args.register == null ? store.threads : store.threadsOfRegister(registerNamed(store, args.register));
    const reading = readingOf(scope, work, agent);
    return JSON.stringify(threads.map((thread) => threadWithUnit(store, fingerprints, thread, reading)));
  },
};

const ANSWER_PROPERTY = {
  type: "string",
  enum: ["review"],
  description: "Only from the agent the thread is assigned to, while the thread asks for a review: review makes the reply the thread's Review answer, once you checked every unit the review asks for, as get_thread gives it under asks. Leave it out of any other reply, such as a question to the spec owner: the thread then still asks for its review.",
};

const WITHDRAW_PROPERTY = {
  type: "array",
  items: { type: "string" },
  description: "The ids, as get_thread gives them, of findings, choices and pointers you gave that are open in the thread and no longer hold, such as those changes since then fixed. In a Review answer, one you leave open says it still holds.",
};

const DONE_PROPERTY = {
  type: "array",
  description: `Only from the agent the thread is assigned to for work, never for a review: the registers it marks done. ${DONE_RULE} An agent that cannot answer marks none. Any other register refuses the whole call and changes nothing.`,
  items: {
    type: "object",
    properties: {
      register: { type: "string", description: "The register id, as get_workflow_state lists them." },
      scope: { type: "string", description: "The id of the module or the product level holding the register; the call's own when left out." },
    },
    required: ["register"],
    additionalProperties: false,
  },
};

/** The registers a reply marks done, each in the module or the product level it names or the call's own. Throws what is wrong. */
function parseDone(work: AgentWork, scope: OpenScope, value: unknown): RegisterAt[] {
  if (value == null) return [];
  if (!Array.isArray(value)) throw new UserFacingError("done must be a list of { register, scope }.");
  const problems: string[] = [];
  const marked = value.flatMap((entry, index): RegisterAt[] => {
    const label = `done ${index + 1}`;
    try {
      if (!isRecord(entry)) throw new UserFacingError(`${label} must be an object, { register, scope }.`);
      const scopeId = entry.scope ?? scope.id;
      const holder = work.desk.scopes().find(({ id }) => id === scopeId);
      if (holder == null) throw new UserFacingError(`${label}: there is no module or product level ${JSON.stringify(scopeId)}.`);
      return [{ scopeId: holder.id, register: registerNamed(holder.store, entry.register, label) }];
    } catch (error) {
      problems.push(refusal(error));
      return [];
    }
  });
  if (problems.length > 0) throw new UserFacingError(problems.join("\n"));
  return [...new Map(marked.map((at) => [`${at.scopeId}/${at.register}`, at])).values()];
}

/** Why the registers a reply marks done are refused: a reply to a thread assigned for a review, or a register that is neither among those the cascade lets be marked done nor among those `written` names, by `scopeId/register`. */
function doneProblems(work: AgentWork, place: ThreadPlace, ask: ThreadAsk, done: readonly RegisterAt[], written: ReadonlySet<string> = new Set()): string[] {
  if (done.length === 0) return [];
  if (ask.kind === "review") return [`Thread ${place.threadId} asks for a review, so the reply marks no register done: a Review answer gives no changes.`];
  const { desk } = work.cascades;
  const open = new Set(desk.markableRegisters(place).map(({ scopeId, register }) => `${scopeId}/${register}`));
  return done.flatMap(({ scopeId, register }) => {
    const key = `${scopeId}/${register}`;
    return open.has(key) || written.has(key) ? [] : [`${register} of ${scopeId} is not marked done: it is not at the front of thread ${place.threadId}'s cascade, as get_thread gives it under front, nor left out of the front because of what the cascade holds unsigned in another register while you can write in it, and it holds nothing a finding or a choice of the thread is open on.`];
  });
}

/** The registers a write changes, by `scopeId/register`. */
function registersWritten(store: Store, scope: OpenScope, changes: readonly ItemChange[]): Set<string> {
  return new Set(changes.flatMap((change) => {
    const register = change.type === "add" ? change.register : store.locate(change.item)?.register;
    return register == null ? [] : [`${scope.id}/${register}`];
  }));
}

/** What a frozen thread is, and the writes and unparkings refused for freezing one, as agents read it. */
const FROZEN_RULE = "A thread whose cascade has no change is frozen while another thread's cascade holds the unit it is on: it takes no message and is assigned to no agent. What would freeze a thread an agent has is refused and changes nothing, naming that thread; the thread it is made for may freeze when your reply comes with it.";

const THREAD_PROPERTY = {
  type: "string",
  description: "The thread assigned to you that this write is for, by its id from get_workflow_state or get_thread, of any module or the product level; scope names where the items are. Every change you make joins that thread's cascade, which holds what it changes until the spec owner signs the change, resolves the thread or parks it.",
};

const REPLY_PROPERTY = {
  type: "object",
  description: `A reply in the thread this write is for, telling the spec owner what changed; it ends your assignment to the thread. The fingerprints of marked mentions are those of the items before this write. ${replyRulesText()}`,
  properties: { text: { type: "string", minLength: 1 }, answer: ANSWER_PROPERTY, findings: FINDINGS_PROPERTY, choices: CHOICES_PROPERTY, withdraw: WITHDRAW_PROPERTY, done: DONE_PROPERTY },
  required: ["text"],
  additionalProperties: false,
};

/**
 * The thread a call for a thread names, found in whichever module or the
 * product level holds it, which may differ from the one the call's items are
 * of; refused unless it is assigned to the calling agent now.
 */
function threadForCall(work: AgentWork, agent: CallingAgent, value: unknown, tool: string): { thread: Thread; held: HeldThread; place: ThreadPlace; holder: OpenScope } {
  if (typeof value !== "string") throw new UserFacingError(`${tool} names no thread. Give thread, the id of a thread assigned to you, which this work is for.`);
  const holder = work.desk.scopes().find(({ store }) => store.threads.some(({ id }) => id === value));
  const thread = holder?.store.threads.find(({ id }) => id === value);
  if (holder == null || thread == null) throw new UserFacingError(`There is no thread ${value}. Read the threads assigned to you with get_workflow_state.`);
  const held = heldByCaller(holder, work, agent, thread);
  if (held == null) throw new UserFacingError(`Thread ${value} is not assigned to you now, so ${tool} cannot be made for it. Work only for a thread assigned to you.`);
  return { thread, held, place: { scopeId: holder.id, threadId: thread.id }, holder };
}

/** The thread of the module or the product level a call works on, which is the one holding the thread the call names. */
function threadOfScope(scope: OpenScope, threadId: string): Thread {
  const thread = scope.store.threads.find(({ id }) => id === threadId);
  if (thread == null) throw new UserFacingError(`There is no thread ${threadId}.`);
  return thread;
}

/** Refuse a call for a parked thread, which takes nothing but unparking, or for a frozen one, which takes no message and is assigned to no agent. */
function refuseClosed(work: AgentWork, place: ThreadPlace): void {
  if (work.cascades.isParked(place)) throw new UserFacingError(`Thread ${place.threadId} is parked: it takes nothing but unparking, with get_parked_changes and unpark_thread, once the spec owner asks for it.`);
  const frozen = work.cascades.frozen(place);
  if (frozen != null) throw new UserFacingError(frozen);
}

/**
 * Refuse a write or an unparking made for the thread `place` when it would
 * leave a thread an agent has frozen, of those it would leave `frozen`, given
 * by id. The thread it is made for counts too, unless it `answers` that
 * thread, since no agent has it then.
 */
function refuseFreezing(work: AgentWork, agentId: AgentId, place: ThreadPlace, frozen: ReadonlySet<string>, answers: boolean): void {
  const held = work.desk.heldAmong(frozen).filter(({ thread }) => !answers || thread.id !== place.threadId);
  if (held.length === 0) return;
  const named = (threads: readonly HeldThread[]) => threads.map(({ scopeId, thread }) => `“${work.cascades.desk.threadLabel({ scopeId, threadId: thread.id })}” (thread ${thread.id})`).join(", ");
  const elsewhere = held.filter(({ thread }) => thread.id !== place.threadId);
  const yours = elsewhere.filter(({ holder }) => holder.agentId === agentId);
  const others = elsewhere.filter(({ holder }) => holder.agentId !== agentId);
  throw new UserFacingError(
    [
      "This is refused and changes nothing.",
      ...(elsewhere.length === held.length ? [] : [`It takes back all that was changed for thread ${place.threadId} while another thread's cascade holds what that thread is on, which would freeze it while you have it: send your reply with it, which ends your assignment.`]),
      ...(yours.length === 0 ? [] : [`It would freeze ${named(yours)}, which you have: answer ${yours.length === 1 ? "it" : "them"}, then send this again.`]),
      ...(others.length === 0 ? [] : [`It would freeze ${named(others)}, which ${others.length === 1 ? "another agent has" : "other agents have"}: send this again once ${others.length === 1 ? "it is" : "they are"} answered, or ask the spec owner in your thread.`]),
    ].join(" "),
  );
}

/** Refuse a change of items for a thread assigned to the agent for a review: a Review answer gives no changes. */
function refuseReview(threadId: string, held: HeldThread): void {
  if (held.ask.kind === "review") throw new UserFacingError(`Thread ${threadId} is assigned to you for a review, so your changes for it are refused: a Review answer gives no changes. Answer with reply_to_thread; one of the thread's workers makes the fixes.`);
}

/** Refuse a write by an agent that works on a thread other than `place`, as an agent works on one thread at a time, naming that thread. */
function refuseWorkElsewhere(work: AgentWork, place: ThreadPlace, agentId: AgentId): void {
  const elsewhere = work.desk.worksElsewhere(agentId, place);
  if (elsewhere != null) {
    throw new UserFacingError(
      `You work on “${work.cascades.desk.threadLabel(elsewhere)}” (thread ${elsewhere.threadId}), and an agent works on one thread at a time, so a write for thread ${place.threadId} is refused. Ask the spec owner to take you off that thread's workers first.`,
    );
  }
}

/** Refuse a call that unparks a thread that is not parked. */
function requireParked(work: AgentWork, place: ThreadPlace): void {
  if (!work.cascades.isParked(place)) throw new UserFacingError(`Thread ${place.threadId} is not parked.`);
}

/** Each item a write for a thread sets, with its kind and the version the write gives it, as a trial copy that applies the write for that thread finds it. */
function itemsSetBy(store: Store, changes: readonly ItemChange[], threadId: string): ItemSetTo[] {
  const written = [...new Set(changes.map((change) => (change.type === "add" ? change.id : change.item)))];
  if (written.length === 0) return [];
  return store.withTrialCopy((trial) => {
    trial.applyChanges(changes, threadId);
    return written.flatMap((itemId) => {
      const kind = trial.storedIndex.get(itemId)?.item.kind ?? store.storedIndex.get(itemId)?.item.kind;
      return kind == null ? [] : [{ itemId, kind, version: trial.versionOf(itemId) }];
    });
  });
}

const writeTool: AgentTool = {
  takesScope: true,
  makes: "write of items",
  description: {
    name: "write_items",
    description:
      `Write, change and remove items of any registers of the module or the product level the call works on, for a thread assigned to you, all or none, following the published rules of each kind of item, from get_register_rules. Name each item by its fingerprint, as a tool gives it, whichever module or the product level holds it. An item missing a required field, referencing none of a kind it must reference, or breaking a rule of its kind (such as a name another item already has, a value of the wrong type, or an operation a step does not offer), is refused with each problem; the rules are checked once all the changes are applied, so their order does not matter. One write never changes a stage together with a stage that builds on it: change the earlier stage, and the later one in another write. A stage is open to the writes made for a thread while everything the thread's cascade holds in the stages it builds on is signed; nothing outside the cascade closes it, and the thread's messages are never held up. Each item a write for a thread makes can be signed once what it rests on is signed, and a removal at once, since it rests on nothing. An added or changed item rests on the current versions of what it references and depends on, but one changed back to exactly what was signed rests on the versions it was signed against; an item changed to exactly what it was stays as it was. Removing an item marks it as removed, a change the spec owner signs like any other: a signed item keeps its place and code until its removal is signed, and an item never signed leaves its register at once. A removed item is neither changed nor removed again. The reply names each item the write added, changed, removed or left, by its code and the fingerprint it goes by now, so you can go on naming them without reading them again. Pass reply to reply in the thread, and pointTo to point the spec owner to a set of items, coverages and impacts that need them. While a change is not signed, its cascade holds the item it added, changed or removed, every item resting on it, and the coverages and impacts on them; signing the change releases them, but for each item it put out of date and each coverage and impact it left without a signature that counts, which the cascade holds until that one is signed itself. A write that would leave its thread's cascade and another's holding the same item, coverage or impact, by changing, putting out of date or building on what another thread's cascade holds, is refused and changes nothing, naming those threads: ask the spec owner, or ask for them to be parked with request_parking, then write again once they are parked. ${FROZEN_RULE} You write only for a thread assigned to you for work, never for one assigned to you for a review, since a Review answer gives no changes; a thread you have for a review refuses only the writes that name it. You work on one thread at a time: each thread keeps a list of its workers, and while you are on the list of an open thread that is not parked, a write for any other thread is refused, naming that thread. A parked thread takes no write. Only the spec owner signs, parks and resolves threads. ${FINGERPRINT_NAMING_RULE}`,
    inputSchema: {
      type: "object",
      properties: {
        thread: THREAD_PROPERTY,
        changes: {
          type: "array",
          description: `Name an item this write adds, wherever a fingerprint goes, as "change:N", N being the place of its add change among the changes, counting from 1, so one write can add items that name each other. ${FINGERPRINT_LINK_RULE}`,
          items: {
            type: "object",
            properties: {
              action: { type: "string", enum: ["add", "change", "remove"] },
              register: { type: "string", description: "For add: the register id." },
              kind: { type: "string", description: "For add: the kind of item, when the register holds several." },
              item: { type: "string", description: "For change and remove: the item's fingerprint." },
              fields: {
                type: "object",
                description: "For add and change: the item's fields by name, as get_register_rules lists them: a text or choice field as text, a flag as true or false, a texts field as a list of texts, a module field as a module's id, an items field as a list of fingerprints, or one fingerprint when single, each fingerprint or \"change:N\" for an item this write adds, a record field as an object of its fields, a records field as a list of such objects, items fields within them as fingerprints too; such as a user story's {\"targetUsers\": [\"<fingerprint>\"], \"outcome\": \"…\", \"reason\": \"…\", \"priority\": \"P1\"}. A text field that is not plain marks an item as mentioned as [CODE](item:FINGERPRINT), as get_items gives it, or an item this write adds as [](change:N). " + MENTION_FORM_TEXT + " get_register_rules gives an example of the fields of an operation and of an abstract test. null empties an optional field. A change replaces only the fields it names, a records field as a whole.",
              },
              references: { type: "array", items: { type: "string" }, description: "The fingerprints of the items it references, besides those its items fields choose, or \"change:N\" for an item this write adds; a change replaces them all. A reference links to an item of a stage this stage builds on." },
              dependencies: { type: "array", items: { type: "string" }, description: "The fingerprints of the items it depends on, or \"change:N\" for an item this write adds; a change replaces them all. A dependency links to an item the register kind of its register lets it depend on, as get_register_rules publishes in the shared rules, of any module or the product level." },
            },
            required: ["action"],
            additionalProperties: false,
          },
        },
        reply: REPLY_PROPERTY,
        pointTo: POINTER_PROPERTY,
      },
      required: ["thread", "changes"],
      additionalProperties: false,
    },
  },
  run: (args, { scope, fingerprints, work, agent }) => {
    const { store } = scope;
    const { desk } = work;
    const { thread, held, place, holder } = threadForCall(work, agent, args.thread, "this write");
    refuseReview(thread.id, held);
    refuseClosed(work, place);
    refuseWorkElsewhere(work, place, agent.id);
    const sent = sentChanges(args.changes);
    const names = new CallNames(fingerprints, addsOf(sent));
    const [changes, reply, pointer] = parsedAll<[ItemChange[], SentReply | null, SentPointer | null]>(names, [
      () => parseChanges(store, fingerprints, scope, sent, names),
      () => parseWriteReply(fingerprints, args.reply, names, work.cascades.desk.revisionNow),
      () => parsePointer(fingerprints, args.pointTo, names),
    ]);
    const ask = threadAsks(thread, desk.reviewAnswersOf(place), desk.cancelledReviewsOf(place));
    const asked = work.desk.askedUnits(place, ask);
    const reviewed = reviewedFor(work, place);
    const touched = touchedFor(store, work.cascades, place, agent.id, held.holder.since, changes);
    const done = reply == null ? [] : parseDone(work, scope, (args.reply as Record<string, unknown>).done);
    if (reply != null) {
      const problems = [
        ...notesProblems(store, work.desk, thread, ask, asked, withdrawableBy(work, place, agent.id), reply, touched),
        ...doneProblems(work, place, ask, done, registersWritten(store, scope, changes)),
      ];
      if (problems.length > 0) throw new UserFacingError(problems.join("\n"));
    }
    refuseFreezing(work, agent.id, place, work.cascades.checkWrite(place, itemsSetBy(store, changes, thread.id)), reply != null);
    const codesBefore = codesNow(store);
    const before = versionsBefore(store, changes);
    const answers = reply == null ? null : { answers: [{ threadId: thread.id, text: reply.text }], author: { kind: "agent", agentId: agent.id } as const };
    // A write answers a thread of its own module or the product level with its changes; a thread of another one takes the reply in its own, checked before anything changes.
    const answersElsewhere = holder.id === scope.id ? null : answers;
    const elsewhereProblem = answersElsewhere == null ? null : holder.store.answerProblem(answersElsewhere.answers);
    if (elsewhereProblem != null) throw new UserFacingError(elsewhereProblem);
    const outcome = store.writeItems(changes, answersElsewhere == null ? answers : null, thread.id);
    if (answersElsewhere != null) holder.store.answerThreads(answersElsewhere.answers, answersElsewhere.author, changes.length > 0);
    const made = changesMade(store, outcome, before);
    desk.noteWritten(agent.id, made.map(({ itemId, after }) => ({ itemId, revision: revisionOf(after) })));
    const messageId = reply == null ? null : (holder.store.threads.find(({ id }) => id === thread.id)?.messages.at(-1)?.id ?? null);
    const pointed = pointer == null ? null : pointedTo(store, scope, pointer);
    if (pointed != null) work.pointOut(pointed.places);
    work.cascades.desk.noteWork(place, { kind: "agent", agentId: agent.id }, messageId, made, {
      notes: notesGiven(store, desk, agent.id, reply ?? { findings: [], choices: [] }, pointed),
      withdrawn: reply?.withdraw ?? [],
      reviewAnswer: reply?.answer === "review" ? reviewAnswerFor(work, agent.id, place, reviewed, touched) : null,
      done,
    });
    if (reply != null) desk.answered(holder.id, thread.id);
    return [
      ...outcomeLines(store, fingerprints, outcome, codesBefore),
      ...(reply == null ? [] : ["Replied, answering the thread; your assignment to it ended, and the spec owner reads your reply."]),
      ...doneLines(done),
      ...(pointed == null ? [] : [pointerLine(store, pointed)]),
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
      "Put the items of one register in the order the page shows them, all or none, for a thread assigned to you for work, never for a review, that is not parked. Name every item the register holds, by its fingerprint, once each, in the order you want, including a removed item that keeps its place until its removal is signed; get_items lists them. Reordering changes no item's fields, references, dependencies, version or signature, and needs no signature. Codes are positions, so a moved item may get another code, and with it another fingerprint: the reply names each item whose code changed, with the fingerprint it goes by now.",
    inputSchema: {
      type: "object",
      properties: {
        thread: THREAD_PROPERTY,
        register: REGISTER_PROPERTY,
        order: {
          type: "array",
          items: { type: "string" },
          description: "The fingerprint of every item of the register, once each, in the order the page should show them.",
        },
      },
      required: ["thread", "register", "order"],
      additionalProperties: false,
    },
  },
  run: (args, { scope, fingerprints, work, agent }) => {
    const { store } = scope;
    const { thread, held, place } = threadForCall(work, agent, args.thread, "this reorder");
    refuseReview(thread.id, held);
    refuseClosed(work, place);
    const register = registerNamed(store, args.register);
    const order = optionalStrings(args, "order", "reorder_items");
    if (order == null) throw new UserFacingError("order must be a list of fingerprints.");
    const outcome = store.reorderItems(register, order.map((fingerprint) => fingerprints.itemOf(fingerprint, "reorder_items").id), thread.id);
    const label = store.registerLabel(register);
    if (!outcome.reordered) return `${label} is already in that order.`;
    return outcome.recoded.length === 0
      ? `Reordered ${label}. No codes moved.`
      : `Reordered ${label}. Codes moved: ${outcome.recoded.map(({ id, before }) => leftNamed(store, fingerprints, id, before)).join(", ")}.`;
  },
};

const replyTool: AgentTool = {
  takesScope: true,
  thread: { argument: "threadId" },
  makes: "thread message",
  description: {
    name: "reply_to_thread",
    description:
      `Add a message to an open thread that is neither parked nor frozen, on a unit or on the register itself, without changing items, such as to ask what the spec owner means, to say why the unit should stay as it is, or to answer a thread asking for a review with a Review answer. A message of the agent the thread is assigned to answers it, which ends the assignment, and may be a Review answer and give findings and choices; any other agent's leaves it waiting with the agent it is assigned to, who is told of it, and gives none of these. Any agent's message may withdraw findings, choices and pointers it gave that are open in the thread. Give only new findings, choices and pointers: those given before stay open until withdrawn, dismissed or the thread is resolved. To answer with changes, use write_items with reply. Pass pointTo to point the spec owner to a set of items, coverages and impacts that need them. Only the spec owner resolves a thread. For a Review answer, the result names each unit it proposed to the spec owner to sign. ${replyRulesText()}`,
    inputSchema: {
      type: "object",
      properties: {
        threadId: { type: "string", description: "The thread to reply to, from get_workflow_state or get_thread." },
        text: { type: "string", minLength: 1, description: "The reply the spec owner reads." },
        answer: ANSWER_PROPERTY,
        findings: FINDINGS_PROPERTY,
        choices: CHOICES_PROPERTY,
        withdraw: WITHDRAW_PROPERTY,
        done: DONE_PROPERTY,
        pointTo: POINTER_PROPERTY,
      },
      required: ["threadId", "text"],
      additionalProperties: false,
    },
  },
  run: (args, { scope, fingerprints, work, agent }) => {
    const { store } = scope;
    const { desk } = work;
    const threadId = stringArgument(args, "threadId");
    const names = new CallNames(fingerprints, [], "a reply sends no changes. Name an item that exists by its fingerprint, or add the item with write_items and give this reply with it.");
    const [text, notes, pointer, done] = parsedAll<[string, SentNotes, SentPointer | null, RegisterAt[]]>(names, [
      () => names.text(stringArgument(args, "text"), "The reply"),
      () => parseNotes(fingerprints, names, args, "The reply", work.cascades.desk.revisionNow),
      () => parsePointer(fingerprints, args.pointTo, names),
      () => parseDone(work, scope, args.done),
    ]);
    const thread = threadOfScope(scope, threadId);
    const place = { scopeId: scope.id, threadId };
    refuseClosed(work, place);
    // Only the agent the thread is assigned to answers it and gives notes; any other agent's message leaves it waiting.
    const answering = heldByCaller(scope, work, agent, thread);
    const givesNotes = notes.answer != null || notes.findings.length > 0 || notes.choices.length > 0 || done.length > 0;
    if (givesNotes && answering == null) {
      throw new UserFacingError(`Thread ${threadId} is not assigned to you now, so you may add a message to it, with a pointer and withdrawals of what you gave, but no answer, findings, choices or done marks.`);
    }
    const unknownWithdrawals = answering == null ? notes.withdraw.filter((id) => !withdrawableBy(work, place, agent.id).has(id)) : [];
    if (unknownWithdrawals.length > 0) throw new UserFacingError(`${unknownWithdrawals.join(", ")} name nothing you gave that is open in thread ${threadId}, so nothing is withdrawn.`);
    const ask = threadAsks(thread, desk.reviewAnswersOf(place), desk.cancelledReviewsOf(place));
    const asked = work.desk.askedUnits(place, ask);
    const reviewed = reviewedFor(work, place);
    const touched = answering != null ? touchedFor(store, work.cascades, place, agent.id, answering.holder.since, []) : new Set<string>();
    if (answering != null) {
      const problems = [...notesProblems(store, work.desk, thread, ask, asked, withdrawableBy(work, place, agent.id), notes, touched), ...doneProblems(work, place, ask, done)];
      if (problems.length > 0) throw new UserFacingError(problems.join("\n"));
    }
    store.answerThreads([{ threadId, text }], { kind: "agent", agentId: agent.id });
    const messageId = store.threads.find(({ id }) => id === threadId)?.messages.at(-1)?.id ?? null;
    const pointed = pointer == null ? null : pointedTo(store, scope, pointer);
    if (pointed != null) work.pointOut(pointed.places);
    work.cascades.desk.noteWork(place, { kind: "agent", agentId: agent.id }, messageId, [], {
      notes: notesGiven(store, desk, agent.id, notes, pointed),
      withdrawn: notes.withdraw,
      reviewAnswer: answering != null && notes.answer === "review" ? reviewAnswerFor(work, agent.id, place, reviewed, touched) : null,
      done,
    });
    if (answering != null) desk.answered(scope.id, threadId);
    else desk.agentMessaged(place, agent.id);
    return [
      answering == null ? "Replied. If the thread waits for an agent, it still does." : "Replied, answering the thread; your assignment to it ended, and the spec owner reads your reply.",
      ...(notes.answer === "review" ? [proposedLine(work, fingerprints, place, messageId)] : []),
      ...doneLines(done),
      ...(pointed == null ? [] : [pointerLine(store, pointed)]),
    ].join("\n");
  },
};

/** The threads an agent names, by their ids, each found in whichever module or the product level holds it; refused for an id that names none. */
function namedThreads(work: AgentWork, value: unknown): ThreadPlace[] {
  if (!isStringList(value) || value.length === 0) throw new UserFacingError("threads must be a list of thread ids, as a refusal or get_thread gives them.");
  return [...new Set(value)].map((threadId) => {
    const holder = work.desk.scopes().find(({ store }) => store.threads.some(({ id }) => id === threadId));
    if (holder == null) throw new UserFacingError(`There is no thread ${threadId}.`);
    return { scopeId: holder.id, threadId };
  });
}

const requestParkingTool: AgentTool = {
  takesScope: true,
  thread: { argument: "thread" },
  makes: null,
  description: {
    name: "request_parking",
    description:
      "Ask the spec owner to park the threads whose cascades hold what your refused write would change, put out of date or build on, as the refusal names them, for a thread assigned to you. Parking sets a cascade's unsigned changes aside, so it holds nothing until it is unparked. The request shows in your thread until the spec owner approves or declines it, and you are told which while the thread is still assigned to you; once they are parked, send your write again. Only a thread that is open, not parked and has unsigned changes can be parked.",
    inputSchema: {
      type: "object",
      properties: {
        thread: { type: "string", description: "The thread assigned to you that the refused write was for." },
        threads: { type: "array", minItems: 1, items: { type: "string" }, description: "The ids of the threads to park, as the refusal names them." },
      },
      required: ["thread", "threads"],
      additionalProperties: false,
    },
  },
  run: (args, { scope, work, agent }) => {
    const { place } = threadForCall(work, agent, args.thread, "this request");
    const named = work.cascades.requestParking(place, agent.id, namedThreads(work, args.threads));
    return `Asked the spec owner to park ${named.map(({ label, threadId }) => `“${label}” (thread ${threadId})`).join(", ")}. The request shows in thread ${place.threadId}; you are told once the spec owner decides, while the thread is still assigned to you.`;
  },
};

/** The store of the module or the product level a version is of, or the one a call works on for a version of none. */
function storeOfVersion(work: AgentWork, scope: OpenScope, version: ItemVersion | null): Store {
  return (version?.scope == null ? null : work.desk.scopes().find(({ id }) => id === version.scope)?.store) ?? scope.store;
}

/** A parked change as an agent reads it: its number, the item, its versions before, after and now, and whether it conflicts. */
function parkedView(work: AgentWork, scope: OpenScope, fingerprints: FingerprintIndex, change: ParkedChangeNow, number: number): Record<string, unknown> {
  const store = storeOfVersion(work, scope, change.after);
  const named = change.now == null ? { item: "not in the spec while the thread is parked", kind: change.kind } : { item: fingerprints.nameOf(change.itemId), kind: change.kind };
  return {
    parked: number,
    ...named,
    before: change.before == null ? "none: the change added the item" : versionView(store, fingerprints, change.kind, change.before),
    after: versionView(store, fingerprints, change.kind, change.after),
    ...(change.conflicting ? { now: change.now == null ? "not in the spec" : versionView(store, fingerprints, change.kind, change.now), conflicting: true } : {}),
  };
}

const parkedChangesTool: AgentTool = {
  takesScope: true,
  thread: { argument: "thread" },
  makes: null,
  description: {
    name: "get_parked_changes",
    description:
      "Read the parked changes of a parked thread assigned to you to unpark. Each has a number, which unpark_thread takes; its item, by its fingerprint while the spec holds it; its version before the change, none for an item the change added; its version after it; and, where the item was changed since the thread was parked, its version now, marked conflicting. A conflicting change needs a new change in unpark_thread; every other one applies again as it was unless you change it.",
    inputSchema: { type: "object", properties: { thread: { type: "string", description: "The parked thread assigned to you." } }, required: ["thread"], additionalProperties: false },
  },
  run: (args, { scope, fingerprints, work, agent }) => {
    const { place } = threadForCall(work, agent, args.thread, "this read");
    requireParked(work, place);
    const changes = work.cascades.parkedChanges(place).map((change, index) => parkedView(work, scope, fingerprints, change, index + 1));
    return JSON.stringify({ thread: place.threadId, conflicting: changes.filter(({ conflicting }) => conflicting === true), notConflicting: changes.filter(({ conflicting }) => conflicting !== true) });
  },
};

const unparkTool: AgentTool = {
  takesScope: true,
  thread: { argument: "thread" },
  makes: "write of items",
  description: {
    name: "unpark_thread",
    description: `Unpark a parked thread assigned to you, in one write, all or none, with a reply in it. Give a new change for each conflicting parked change, by its number from get_parked_changes; keep each other one, or change it too. A change gives the item's fields, merged onto its version after the parked change, its references and dependencies, each replacing those of that version, and removed, to remove it or keep it removed; an item the parked change added, and that the spec no longer holds, comes back under the same id. Each item is checked by the rules a write checks, apart from the stage rule, and keeps what its version after the parked change already links to in an archived module. Unparking takes the thread's Hold again, so it is refused, changing nothing, when it would change, put out of date or build on what another thread's cascade holds, naming those threads: ask for them to be parked with request_parking, then unpark again. ${FROZEN_RULE} ${FINGERPRINT_RULE}`,
    inputSchema: {
      type: "object",
      properties: {
        thread: { type: "string", description: "The parked thread assigned to you." },
        changes: {
          type: "array",
          items: {
            type: "object",
            properties: {
              parked: { type: "integer", minimum: 1, description: "The number get_parked_changes gives the parked change." },
              fields: { type: "object", description: "The item's fields by name, as write_items takes them, merged onto its version after the parked change." },
              references: { type: "array", items: { type: "string" }, description: "The fingerprints of the items it references, replacing those of its version after the parked change." },
              dependencies: { type: "array", items: { type: "string" }, description: "The fingerprints of the items it depends on, replacing those of its version after the parked change." },
              removed: { type: "boolean", description: "Whether the item is removed." },
            },
            required: ["parked"],
            additionalProperties: false,
          },
        },
        reply: { type: "string", minLength: 1, description: `The reply in the thread, telling the spec owner how you unparked it; it ends your assignment to the thread. ${replyRulesText()}` },
        done: DONE_PROPERTY,
      },
      required: ["thread", "changes", "reply"],
      additionalProperties: false,
    },
  },
  run: (args, { scope, fingerprints, work, agent }) => {
    const { thread, place, holder } = threadForCall(work, agent, args.thread, "this unparking");
    requireParked(work, place);
    const parked = work.cascades.parkedChanges(place);
    const names = new CallNames(fingerprints, [], "unparking adds no items. Name an item that exists by its fingerprint.");
    const problems: string[] = [];
    const given = new Map<number, Record<string, unknown>>();
    for (const [index, entry] of (Array.isArray(args.changes) ? args.changes : []).entries()) {
      const number = isRecord(entry) && typeof entry.parked === "number" ? entry.parked : null;
      if (number == null || number < 1 || number > parked.length) problems.push(`Change ${index + 1} names no parked change; give parked, a number get_parked_changes gives.`);
      else if (given.has(number)) problems.push(`Parked change ${number} is given twice.`);
      else given.set(number, entry as Record<string, unknown>);
    }
    if (!Array.isArray(args.changes)) problems.push("changes must be a list of { parked, … }.");
    const [items, reply, done] = parsedAll<[ItemSetTo[], string, RegisterAt[]]>(names, [
      () => {
        const made = parked.map((change, index): ItemSetTo => {
          const entry = given.get(index + 1);
          const label = `Parked change ${index + 1}`;
          if (entry == null) {
            if (change.conflicting) problems.push(`${label} conflicts with what changed since the thread was parked: give it a new change.`);
            return { itemId: change.itemId, kind: change.kind, version: change.after };
          }
          const store = storeOfVersion(work, scope, change.after);
          const kept = Object.values(store.linksOfVersion(change.kind, change.after, change.itemId)).flat();
          const links = (name: "references" | "dependencies") => {
            const value = entry[name];
            if (value == null) return change.after[name];
            if (!isStringList(value)) throw new UserFacingError(notFingerprints(label, name));
            return resolveLinks(names, value, `${label}, ${name}`, kept);
          };
          const fields = parseFields(store, names, change.kind, entry.fields, label, kept);
          const removed = entry.removed == null ? change.after.removed : entry.removed === true;
          return { itemId: change.itemId, kind: change.kind, version: versionIn(change.after.scope, { content: { ...change.after.content, ...(fields ?? {}) }, references: links("references"), dependencies: links("dependencies"), removed }) };
        });
        if (problems.length > 0) throw new UserFacingError(problems.join("\n"));
        return made;
      },
      () => names.text(stringArgument(args, "reply"), "The reply"),
      () => parseDone(work, scope, args.done),
    ]);
    // Everything that could refuse the call is checked before anything changes: the unparking, then the reply, which goes in while the thread is still parked.
    refuseFreezing(work, agent.id, place, work.cascades.checkUnpark(place, items), true);
    const returned = new Set(items.map(({ kind, version }) => {
      const store = storeOfVersion(work, scope, version);
      return `${work.desk.scopes().find((each) => each.store === store)!.id}/${store.workflow.registerOfKind(kind)}`;
    }));
    const unmarkable = doneProblems(work, place, { kind: "unpark" }, done, returned);
    if (unmarkable.length > 0) throw new UserFacingError(unmarkable.join("\n"));
    holder.store.answerThreads([{ threadId: thread.id, text: reply }], { kind: "agent", agentId: agent.id });
    const replyId = holder.store.threads.find(({ id }) => id === thread.id)?.messages.at(-1)?.id ?? null;
    work.cascades.unpark(place, items, { kind: "agent", agentId: agent.id }, replyId, done);
    work.desk.noteWritten(agent.id, items.flatMap(({ itemId, version }) => (version == null ? [] : [{ itemId, revision: revisionOf(version) }])));
    work.desk.answered(holder.id, thread.id);
    return [`Unparked thread ${thread.id}: its changes are back in the spec, and it holds what they reach again. Replied, answering the thread; your assignment to it ended.`, ...doneLines(done)].join("\n");
  },
};

const createModuleTool: AgentTool = {
  takesScope: false,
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

const openThreadTool: AgentTool = {
  takesScope: true,
  makes: "thread message",
  description: {
    name: "open_thread",
    description:
      "Open a thread on a register that is not a closed stage, for work the spec owner asked of you outside the project, such as in your conversation with them, while you work on no thread: you work on a thread while you are on the list of workers of an open thread that is not parked. A coding agent brings such work into a thread it is a worker of with continue_thread. It starts with your message saying, in your words, what they asked, and it is assigned to you. Every write you make for that work names this thread, and its changes join the thread's cascade; you answer it with a reply once the work is done.",
    inputSchema: {
      type: "object",
      properties: {
        register: REGISTER_PROPERTY,
        text: { type: "string", minLength: 1, description: "What the spec owner asked of you, in your words, in a sentence or two; the spec owner reads it as the thread's first message." },
      },
      required: ["register", "text"],
      additionalProperties: false,
    },
  },
  run: (args, { scope, fingerprints, work, agent }) => {
    const { store } = scope;
    const register = registerNamed(store, args.register);
    const why = work.cannotTake(agent.id, scope.id, register);
    if (why != null) throw new UserFacingError(`You cannot take a thread on ${store.registerLabel(register)}. ${why}`);
    const names = new CallNames(fingerprints, [], "a thread opens with no changes. Name an item that exists by its fingerprint.");
    const text = names.text(stringArgument(args, "text"), "The message");
    const threadId = store.openRegisterThreadAsAgent(register, text, agent.id);
    const messageId = store.threads.find(({ id }) => id === threadId)!.messages[0]!.id;
    const wait = work.desk.setWaiting(scope.id, threadId, messageId);
    work.desk.assign(wait.id, agent.id);
    return `Opened thread ${threadId} on ${store.registerLabel(register)}, assigned to you. Name it as thread in each write for this work, and answer it with a reply once the work is done.`;
  },
};

const continueThreadTool: AgentTool = {
  takesScope: true,
  thread: { argument: "thread" },
  makes: "thread message",
  description: {
    name: "continue_thread",
    description:
      "For a coding agent: bring work the spec owner asked of you outside the project, such as in your conversation with them, into a thread you are one of the workers of, open and neither parked nor frozen, while it is assigned to no agent: it adds your message saying, in your words, what they asked, and the thread is assigned to you again. You work on one thread at a time, so open a thread with open_thread only while you work on none. When what they asked has nothing to do with that thread's work, tell them in your conversation instead: they resolve that thread or park it, or let the work join it.",
    inputSchema: {
      type: "object",
      properties: {
        thread: { type: "string", description: "The thread you are one of the workers of, by its id from get_workflow_state or get_thread." },
        text: { type: "string", minLength: 1, description: "What the spec owner asked of you, in your words, in a sentence or two; the spec owner reads it as your message in the thread." },
      },
      required: ["thread", "text"],
      additionalProperties: false,
    },
  },
  run: (args, { scope, fingerprints, work, agent }) => {
    const { store } = scope;
    if (agent.kind !== "coding") throw new UserFacingError("Only a coding agent continues a thread: the spec owner asks an internal agent only in the project.");
    const threadId = stringArgument(args, "thread");
    const thread = threadOfScope(scope, threadId);
    const place = { scopeId: scope.id, threadId };
    if (thread.resolution != null) throw new UserFacingError(`Thread ${threadId} is resolved. Open a thread with open_thread for this work while you work on none.`);
    if (!work.desk.workersOf(place).includes(agent.id)) {
      throw new UserFacingError(`You are not one of the workers of thread ${threadId}: the agent that opened it and each agent assigned to it for work, until the spec owner takes it off. Open a thread with open_thread for this work while you work on none.`);
    }
    refuseClosed(work, place);
    const waiting = waitOf(scope, work, thread);
    if (waiting?.holder != null) throw new UserFacingError(`Thread ${threadId} is assigned to ${waiting.holder.agentId === agent.id ? "you" : "an agent"} now, so it is not continued: answer it, or wait until the spec owner ends that assignment.`);
    const names = new CallNames(fingerprints, [], "a message adds no items. Name an item that exists by its fingerprint.");
    const text = names.text(stringArgument(args, "text"), "The message");
    store.answerThreads([{ threadId, text }], { kind: "agent", agentId: agent.id });
    const messageId = store.threads.find(({ id }) => id === threadId)!.messages.at(-1)!.id;
    work.desk.assign(work.desk.setWaiting(scope.id, threadId, messageId).id, agent.id);
    return `Continued thread ${threadId}, assigned to you. Name it as thread in each write for this work, and answer it with a reply once the work is done.`;
  },
};

const READ_TOOLS: readonly AgentTool[] = [workflowStateTool, registerRulesTool, itemsTool, threadTool, threadsTool, imagesTool, textFileTool];

/** The read tools other modules give, each working on the module or the product level a call names, as get_items does. */
function addedReadTools(set: ToolSet): AgentTool[] {
  return set.additions.flatMap(({ readTools = [] }) =>
    readTools.map((tool): ScopedTool => ({
      description: tool.description,
      takesScope: true,
      makes: null,
      run: (args, call) => tool.run(call.scope.store, args, agentReading(call)),
    })),
  );
}

function toolsFor(set: ToolSet): AgentTool[] {
  return [
    ...READ_TOOLS,
    ...addedReadTools(set),
    parkedChangesTool,
    openThreadTool,
    continueThreadTool,
    writeTool,
    reorderTool,
    replyTool,
    requestParkingTool,
    unparkTool,
    reportCannotAnswerTool,
    ...(set.addModule == null ? [] : [createModuleTool]),
  ];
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
  description: "The id of the module, or of the product level, to work on, as get_workflow_state called with no scope lists them or a thread assigned to you gives it. Working on it does not move the spec owner's page.",
};

/** A tool as it is listed: one that works on any module or the product level takes scope, unless it names a thread, whose module or product level it works on. */
function describedTool(tool: AgentTool): AgentToolDescription {
  if (!tool.takesScope || tool.thread != null) return tool.description;
  const schema = tool.description.inputSchema as { properties?: Record<string, unknown> };
  return { ...tool.description, inputSchema: { ...schema, properties: { ...schema.properties, scope: SCOPE_PROPERTY } } };
}

/**
 * The module or the product level a call works on: that of the assigned
 * thread it names, if it names one, else the one `scope` names by its id;
 * null for a call that names neither.
 */
function scopeOfCall(named: unknown, work: AgentWork, assigned: HeldThread | null): OpenScope | null {
  if (named != null && typeof named !== "string") throw new UserFacingError("scope must be the id of a module or of the product level.");
  if (assigned != null) {
    const held = work.desk.scope(assigned.scopeId);
    if (named != null && named !== held.id) throw new UserFacingError(`The thread this call is about is in ${scopeText(held)}, not in scope ${JSON.stringify(named)}.`);
    return held;
  }
  if (named == null) return null;
  const found = work.desk.scopes().find(({ id }) => id === named);
  if (found == null) throw new UserFacingError(`There is no scope ${JSON.stringify(named)}. get_workflow_state called with no scope lists each module and the product level under scopes, by its id.`);
  return found;
}

/** The module or the product level holding the thread a call names, by the argument `argument`. */
function scopeOfThread(work: AgentWork, value: unknown, argument: string): OpenScope {
  if (typeof value !== "string") throw new UserFacingError(`${argument} must be the id of a thread, as get_workflow_state or get_thread gives it.`);
  const holder = work.desk.scopes().find(({ store }) => store.threads.some(({ id }) => id === value));
  if (holder == null) throw new UserFacingError(`There is no thread ${value}.`);
  return holder;
}

/**
 * Run one tool for an agent, synchronously, so the host can take the call
 * as one change. Throws a message the agent can act on when the call fails.
 */
export function callAgentTool(name: string, args: Arguments, work: AgentWork, agent: CallingAgent): ToolAnswer {
  const tool = toolNamed(name, work);
  const assigned = assignedNamedBy(tool, args, work, agent);
  const { scope: named, ...rest } = args;
  if (!tool.takesScope) return tool.run(rest, { work, agent, assigned });
  // A call naming a thread works on that thread's module or product level, and takes no scope.
  const scope = tool.thread != null ? scopeOfThread(work, args[tool.thread.argument], tool.thread.argument) : scopeOfCall(named, work, assigned);
  if (scope == null) {
    if (tool.runWithoutScope != null) return tool.runWithoutScope(rest, { work, agent, assigned });
    throw new UserFacingError("Pass scope, the id of the module or of the product level to work on. get_workflow_state called with no scope lists each by its id.");
  }
  return tool.run(rest, { scope, fingerprints: new FingerprintIndex(work.desk.scopes(), work.desk.archivedScopes(), scope.store), work, agent, assigned });
}
