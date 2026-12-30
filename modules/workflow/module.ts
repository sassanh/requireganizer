import { comparer } from "mobx";
import { addMiddleware, cast, destroy, getEnv, getRoot, getSnapshot, getType, hasEnv, hasParent, type IAnyStateTreeNode, type Instance, recordPatches, types } from "mobx-state-tree";

import { joinedUnitText, type NamedUnit, unitText, type UnitText, UserFacingError } from "lib/errors";
import { newId } from "utilities";

import { OwnedViews, viewsOf } from "./cachedViews";
import {
  type FieldDefinition,
  type ItemsFieldDefinition,
  itemsFields,
  type ModuleReader,
  namedModules,
  ownFieldValues,
  placedFields,
  placeLabel,
  type ReadItem,
  referenceRuleApplies,
  referenceRuleCondition,
  ScopeLevel,
  SELF_DEPENDENCY_LIMIT,
  type ShownParts,
  type StageDefinition,
  type Workflow,
} from "./definition";
import { fingerprint } from "./hash";
import { mentionedName, mentionFormProblem, type NameForms } from "./nameForms";
import {
  type Basis,
  chosenItems,
  type CoverageSignature,
  type FieldValue,
  type ImpactSignature,
  type ItemContent,
  type ItemSignature,
  type ItemHistory,
  type ItemVersion,
  itemFingerprint,
  type KeptVersion,
  type RecordContent,
  recordsValue,
  recordValue,
  revisionOf,
  type SetBasis,
  type SignatureRecord,
  type Signer,
  SPEC_OWNER,
  textsValue,
  textValue,
} from "./records";
import {
  type RemovedUnit,
  type Thread,
  type ThreadAnswer,
  type ThreadAuthor,
  keptMentions,
  keptMessageText,
  mentionMarkup,
  mentionsIn,
  replaceMentions,
  type ThreadMessage,
} from "./threads";
import {
  coverageUnitId,
  impactUnitId,
  LinkReason,
  NotApprovedReason,
  dependencyCycles,
  oneActGroups,
  parseUnitId,
  REMOVED_ITEM,
  SignableCategory,
  type SignatureFocusMove,
  type RegisterProgress,
  type UnitAddress,
  unitRestsOn,
} from "./units";

/** A list of item ids, kept whole as it is set: frozen, and still refused unless it is a list of strings. */
const ItemIds = types.refinement("ItemIds", types.frozen<readonly string[]>(), (value) => Array.isArray(value) && value.every((id) => typeof id === "string"));

export const ItemModel = types.model("Item", {
  id: types.identifier,
  kind: types.string,
  content: types.frozen<ItemContent>(),
  /** Items of a stage this item's stage builds on directly, by id. */
  references: types.optional(ItemIds, []),
  /** Items it relies on, of its own scope, another or the product level, by id. */
  dependencies: types.optional(ItemIds, []),
  /** The version of each item it references or depends on, as it was last written or signed against; what it rests on is read through `versionsRestedOn` alone. */
  basis: types.optional(types.frozen<Basis>(), {}),
  /** The last signature on the item; it counts only while it covers the item's current version. */
  signature: types.optional(types.maybeNull(types.frozen<ItemSignature>()), null),
  /** Whether it is removed: it stays in its register until its removal is signed, unless it was never signed. */
  removed: types.optional(types.boolean, false),
  /** When it was added; null when that is not known, such as for an item imported without its history. */
  addedAt: types.optional(types.maybeNull(types.string), null),
  /** Each version it had, oldest first, the last its current one, with when it was made and each signature given to it; none while nothing is kept. Only the host holds it: the page reads it on demand. */
  history: types.optional(types.frozen<readonly KeptVersion[]>(), []),
});

export type Item = Instance<typeof ItemModel>;

/** Whether two lists of item ids are the same, in the same order. */
function sameIds(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

/**
 * Set an item's references and dependencies, each only where it changes: a
 * list set again, even the same, would reach every reader of it and go to the
 * page as a change.
 */
function setLinks(item: Item, references: readonly string[], dependencies: readonly string[]): void {
  if (!sameIds(item.references, references)) item.references = [...references];
  if (!sameIds(item.dependencies, dependencies)) item.dependencies = [...dependencies];
}

/** A register of any register kind: its items, and when it last became complete. */
export const RegisterModel = types.model("Register", {
  /** Its items in its order, each removed item that has left it among them for as long as it is kept. */
  items: types.array(ItemModel),
  /** When the register last went from not complete to complete; null while that is unknown, such as after an import without signature times. */
  completedAt: types.optional(types.maybeNull(types.string), null),
});

export type Register = Instance<typeof RegisterModel>;

/** A stage: a register that also takes in the items of the stages it builds on and asks for their coverages and the impacts of their changes. */
export const StageModel = RegisterModel.named("Stage").props({
  /** The version of each item of the stages it builds on, as it last took it in. */
  intake: types.map(types.frozen<ItemVersion>()),
  /** The last signature on the coverage of each item it covers, by that item's id. */
  coverages: types.map(types.frozen<CoverageSignature>()),
  /** The last signature on the impact on each item it took in, by that item's id. */
  impacts: types.map(types.frozen<ImpactSignature>()),
});

export type Stage = Instance<typeof StageModel>;

/** The registers a workflow defines, each by its id, stored as its register kind holds it: a stage as a stage, any other as a register. */
function registersModel(workflow: Workflow) {
  return types.model(
    "Registers",
    Object.fromEntries(workflow.registerIds.map((id) => [id, workflow.isStage(id) ? types.optional(StageModel, {}) : types.optional(RegisterModel, {})])),
  );
}

/** One item of another module or of the product level, as a list of its items gives it. */
export interface ListedItem {
  id: string;
  code: string;
  register: string;
  kind: string;
  /** The name it is shown by, where its kind gives its items names. */
  name: string | null;
  /** Its name in each form a marked mention may show it in, where its kind gives them; null otherwise. */
  nameForms: NameForms | null;
  /** The names it is found by for a marked mention. */
  foundBy: readonly string[];
  /** Whether an item's text may mention it. */
  mentionableInItemText: boolean;
  removed: boolean;
}

/** An item of a scope as every scope names it, apart from which scope holds it. */
export interface OwnItem {
  code: string;
  /** The name it is shown by, where its kind gives its items names; null otherwise. */
  name: string | null;
  /** Its name in each form a marked mention may show it in, where its kind gives them; null otherwise. */
  nameForms: NameForms | null;
  kind: string;
  /** Its text as it is now, after its kind's prefix. */
  text: string;
  register: string;
  /** The labels of its kind and register, as its scope's definition gives them. */
  labels: { kind: string; register: string };
  removed: boolean;
  approved: boolean;
  /** Whether it is signable, in its own register of its own scope. */
  signable: boolean;
}

/**
 * A module or the product level, as the other scopes of
 * its project read it and as a move between scopes changes it. Every scope
 * is one: these are its own views and actions.
 */
export interface Scope {
  readonly workflow: Workflow;
  /** Whether it takes part in its project; true for a scope on its own. */
  readonly takesPart: boolean;
  /** Its items, as a kind's rules read them. */
  readonly reader: ModuleReader;
  /** Each item it stores by id, with its register: those in their registers, and the removed items that left them and are kept. */
  readonly storedIndex: ReadonlyMap<string, { item: Item; register: string }>;
  /** Every item its items in their registers, threads and stages name: by a link, a basis, a signature's basis, an impact asked for, or a marked mention. */
  readonly namedItems: ReadonlySet<string>;
  /** The removed items it keeps after they left their registers, by id. */
  readonly leftItems: readonly string[];
  /** Keep, with each of its threads on an item of `ids`, or on a coverage or an impact of one, the name of what it is on and what the item says, while a scope still stores the item. */
  markThreadsRemoved(ids: ReadonlySet<string>): void;
  /** Sign a unit of it as part of a set, once `signSet` found that it can be. */
  signInSet(unitId: string, signer: Signer, basis: SetBasis): void;
  /** Delete each item of `ids` it stores, and forget what its stages took in of them. */
  forget(ids: ReadonlySet<string>): void;
  /** The text of an item it stores as it is now. */
  textOf(id: string): string;
  locate(id: string): { item: Item; register: string } | null;
  /** The version of an item it stores; null for one it does not store. */
  versionOf(id: string): ItemVersion | null;
  codeOf(id: string): string | null;
  itemStanding(id: string): { approved: boolean; outOfDate: boolean } | null;
  /** An item of its project: its own, or another scope's; null for none. */
  findLinked(id: string): LinkedItem | null;
  unitState(unitId: string): UnitState | null;
  signingCovers(unitId: string): string | null;
  /** Whether a unit is signable now; with `signedFirst`, once the items it names are signed, as an act signing them first would leave it. */
  signable(unitId: string, signedFirst?: ReadonlySet<string>): boolean;
  /** Whether a unit is signable, as `signable` says, and its register lets units like it be signed in a set. */
  signableInSet(unitId: string, signedFirst?: ReadonlySet<string>): boolean;
  /** One of its items as every scope names it; null for an item it does not hold. */
  ownItem(id: string): OwnItem | null;
  /** Every item of it not yet removed, in page order. */
  listedItems(): ListedItem[];
  /** Its items as the texts of another scope mark them mentioned, where the project names it `moduleName`. */
  mentionCandidatesAs(moduleName: string): ScopeMentionCandidate[];
  /** Every item one of its items depends on. */
  dependenciesOf(item: Item): string[];
  /** Everything one of its items names now: each item it references or depends on, and each module. */
  heldLinks(item: Item): ReadonlySet<string>;
  /** Of `heldLinks`, those the item's state rests on: all but the items of another scope that takes no part in the project now, which it is linked to and nothing more. */
  restingLinks(item: Item): string[];
  /** For every item its items link to, those items. */
  linkingItems(): ReadonlyMap<string, string[]>;
  coverageStates(register: string): CoverageState[];
  impactStates(register: string): ImpactState[];
  /** Where a stage's coverages are, read without their standing, so that what decides a unit's standing can read it. */
  coverageUnits(register: string): CoverageUnit[];
  /** Where a stage's impacts are, read without their standing, as `coverageUnits` is. */
  impactUnits(register: string): ImpactUnit[];
  /**
   * The coverages and impacts of a stage whose signature does not count, by
   * id, each with the items that keep it from counting: of the items the
   * unit covers now and those its signature recorded, each the signature
   * does not record as it is now, all of them while it has none. It reads no
   * unit's standing, as `coverageUnits` reads none.
   */
  leftUnsignedThrough(register: string): ReadonlyMap<string, readonly string[]>;
  /**
   * Whether an item of it, signed or not, is out of date through `linkId`:
   * it links to that item, which differs from the version it rests on. It
   * reads no unit's standing, as `coverageUnits` reads none.
   */
  outOfDateThrough(itemId: string, linkId: string): boolean;
  /** Its items out of date because of `id`, which may be another scope's. */
  outOfDateBecauseOf(id: string): string[];
  shownNameOf(id: string): string | null;
  /** What a removed item of it that left its register said: as it is kept, or as a thread on it keeps it once it is not; null for none. */
  removedItemText(itemId: string): string | null;
  isClosed(register: string): boolean;
  /** Every register that is complete. */
  readonly completeRegisters: string[];
  dependentsRefusing(ids: readonly string[], place: { register: string; scope: Scope }): { dependent: string; on: string }[];
  /** Items as they would leave it for another scope; throws why they cannot. */
  leaving(ids: readonly string[]): MovedItem[];
  /** What `attempt` gives on a copy of it standing in its place in its project, trying changes while the project stays as it is; the copy ends once `attempt` returns or throws. */
  withTrialCopy<Result>(attempt: (copy: Scope) => Result): Result;
  takeOut(ids: string[]): MovedItem[];
  putIn(register: string, moved: readonly MovedItem[]): void;
  restoreSigned(itemId: string): void;
  /** Apply changes as far as they go, returning their problems: on a trial copy, as a check tries them before a change is made, for a thread, `forThread`, or for none. */
  applyChanges(changes: readonly ItemChange[], forThread?: string | null): { outcome: ChangeOutcome; problems: UnitText[] };
  answerProblem(answers: readonly ThreadAnswer[]): string | null;
  recordCompletions(registers: readonly string[]): void;
  /** Return items, each of the scope it is given with, to versions kept elsewhere, with no stage rule. Throws when an item would close a dependency cycle, leaving the caller to take back what it set. */
  returnItems(returns: readonly ScopedReturn[]): void;
  /** Set items of it to versions kept elsewhere, as the first step of `returnItems`, which alone calls it: what they rest on is not set yet. */
  setReturned(returns: readonly ItemReturn[]): void;
  /** Rest the items of `restedOn` that it stores on what they link to now, as the last step of `returnItems`, which alone calls it; each comes with the versions it rested on before. */
  restReturned(restedOn: ReadonlyMap<string, Basis>): void;
  /** The versions an item rests on: while it is as it was signed, those it was signed against, else those it was last written against. */
  versionsRestedOn(item: Item): Basis;
  /** Everything a version of an item names, as `heldLinks` gives it for an item as it is now; `itemId` is the item's own id. */
  linksHeldBy(kind: string, version: LinkingVersion, itemId: string): ReadonlySet<string>;
  /** The problems of items of it as they stand, by the rules a write checks apart from the stage rule; what `heldBefore` or `comingBack` gives of a scope that takes no part in the project stays, as `itemProblems` of the scope says. */
  itemProblems(ids: readonly string[], heldBefore: (id: string) => ReadonlySet<string>, comingBack: (id: string) => ReadonlySet<string>): UnitText[];
  /** Each dependency cycle among `ids` and what they depend on, naming its items in order; read without reading any item's state. */
  dependencyCycleProblems(ids: readonly string[]): UnitText[];
}

/** An item of a project as a scope finds it, in its register or kept after it left it, with the scope that holds it. */
export interface LinkedItem {
  version: ItemVersion;
  kind: string;
  register: string;
  scope: Scope;
  /** Whether the scope that holds it takes part in the project; true for the finding scope's own item. */
  takesPart: boolean;
}

/** What a trial copy of a scope is made with: its project, with the copy in the place of the scope it copies. */
interface TrialEnvironment {
  readonly project: ScopeProject | null;
}

/** A scope as its project holds it. */
export interface ProjectScope {
  /** The id the project gives it: a module's, or the product level's. */
  id: string;
  /** What another scope names it by, before the code of one of its items: "Name/CODE". */
  name: string;
  /** Whether it is a module or the product level, whose registers follow a workflow of their own. */
  level: ScopeLevel;
  scope: Scope;
  /**
   * Whether it takes part in the project. The items of one that does not,
   * such as an archived module, are named wherever something names them
   * already, and are nothing else to the project: no item is out of date
   * because of them, no new link or mention names them, and none of them is
   * signable.
   */
  takesPart: boolean;
}

/**
 * The project that holds scopes, as each of them reads it: whatever
 * holds scopes gives this at its root. A scope on its own is of no project.
 */
export interface ScopeProject {
  /** Every scope taking part in the project, in the order the page lists them: none while the project has no modules. */
  readonly scopes: readonly ProjectScope[];
  /** Every scope whose items the project names: those taking part, then those that do not. */
  readonly namedScopes: readonly ProjectScope[];
  /** The scope storing an item by its id, in its register or kept after it left it, whether or not it takes part; null for an id none of them stores. */
  scopeOf(id: string): ProjectScope | null;
  /** The id the project holds a scope under, whether or not the scope takes part, such as the one module of a project without modules; null for a scope it does not hold. */
  scopeIdOf(scope: Scope): string | null;
  /** The name people read a scope of the project by, by the id the project holds it under, archived modules included; null for an id that names none. */
  displayNameOf(id: string): string | null;
  /** Every scope the project holds, whether or not it takes part, archived modules included. */
  readonly heldScopes: readonly Scope[];
  /** Whether this is an earlier state of the project, shown in a preview, in which nothing is signable. */
  readonly inPreview: boolean;
  /** What another module decides of threads in place of parts of the stage rule; null for a project that follows the stage rule alone. */
  readonly threadRules: ThreadWorkRules | null;
  /** Which other scopes each scope lets its items depend on, as another module decides it. */
  readonly scopeDependencies: ScopeDependencies;
}

/**
 * Which other scopes each scope of a project lets its items depend on, as
 * another module decides it from items it keeps: a scope's items depend on
 * another scope's items only through the item by which their own scope may
 * depend on that scope, and count as depending on that item too.
 */
export interface ScopeDependencies {
  /**
   * The item of the scope `from` by which its items may depend on the scope
   * its project holds under `onId`, and whether it is removed: one that is not
   * removed when it has one, else a removed one it still stores; null for
   * none.
   */
  itemOf(from: Scope, onId: string): { id: string; removed: boolean } | null;
}

/**
 * What another module decides of open threads and of the units their own
 * work holds, in place of parts of the stage rule, such as a module that
 * keeps each thread's own work on the spec. A project with none follows the
 * stage rule alone: every open thread keeps what it is on from being
 * approved or complete, and every signature, message and write waits for
 * the stages its register builds on.
 */
export interface ThreadWorkRules {
  /** Whether an open thread keeps the unit or the register it is on from being approved or complete. */
  blocksWhatItIsOn(threadId: string): boolean;
  /** The open thread whose own work holds a unit, by its id; null for a unit no thread's work holds, which follows the stage rule. */
  holdingThread(unitId: string): string | null;
  /**
   * Why a register of the scope the project holds under `scopeId` is closed
   * now to an open thread's messages and its resolution; null while it is
   * open. It takes the place of the stage rule for them. Opening a thread is
   * not asked here: that follows the stage rule alone.
   */
  closedToMessages(scopeId: string | null, threadId: string, register: string): string | null;
  /** Why a register of the scope the project holds under `scopeId` is closed now to the writes made for a thread; null while it is open. It takes the place of the stage rule for them. */
  closedToWrites(scopeId: string | null, threadId: string, register: string): string | UnitText | null;
  /**
   * Why a unit that a thread's own work holds cannot be signed yet, apart
   * from its signature; null when it can. It takes the place of the stage
   * rule for that unit. With `signedFirst`, the items it names count as
   * signed, as they are once an act that signs them first comes to the
   * unit; only the project's host is asked that.
   */
  closedToSigning(unitId: string, signedFirst?: ReadonlySet<string>): string | UnitText | null;
  /** The items an open thread's own work changed, which are kept after they leave their registers, as named items are, while that work may still bring them back. */
  keptItems(): ReadonlySet<string>;
}

/** What a project holding scopes gives: its scopes, each with whether it takes part, and how it names them. */
export interface ScopeProjectSource {
  namedScopes: () => readonly ProjectScope[];
  scopeIdOf: (scope: Scope) => string | null;
  displayNameOf: (id: string) => string | null;
  heldScopes: () => readonly Scope[];
  inPreview: () => boolean;
  threadRules: () => ThreadWorkRules | null;
  scopeDependencies: () => ScopeDependencies;
}

/** The project holding `namedScopes`, each stored item of them found by one index of the whole project, cached as long as `views` live. */
export function scopeProject({ namedScopes, scopeIdOf, displayNameOf, heldScopes, inPreview, threadRules, scopeDependencies }: ScopeProjectSource, views: OwnedViews): ScopeProject {
  const named = views.cachedView(namedScopes);
  const index = views.cachedView(() => new Map(named().flatMap((module) => [...module.scope.storedIndex.keys()].map((id): [string, ProjectScope] => [id, module]))));
  const scopes = views.cachedView(() => named().filter(({ takesPart }) => takesPart));
  return {
    get scopes() {
      return scopes();
    },
    get namedScopes() {
      return named();
    },
    scopeOf: (id) => index().get(id) ?? null,
    scopeIdOf,
    displayNameOf,
    get heldScopes() {
      return heldScopes();
    },
    get inPreview() {
      return inPreview();
    },
    get threadRules() {
      return threadRules();
    },
    get scopeDependencies() {
      return scopeDependencies();
    },
  };
}

/** The project a scope is part of: the one holding it, or for a trial copy the one its environment gives; null for a scope on its own. */
function projectOf(scope: IAnyStateTreeNode): ScopeProject | null {
  if (hasParent(scope)) return getRoot(scope) as unknown as ScopeProject;
  return hasEnv(scope) ? getEnv<TrialEnvironment>(scope).project : null;
}

/**
 * What `attempt` gives on copies of `scopes`, all of one project, each
 * standing in its own place in one trial of that project, so that changes
 * tried on several of them read each other's: trying changes while the
 * project stays as it is. `copyOf` gives the copy of each of `scopes`. The
 * copies and the project they stand in end once `attempt` returns or throws.
 */
export function withTrialCopies<S extends Scope, Result>(scopes: readonly S[], attempt: (copyOf: (scope: S) => S) => Result): Result {
  const nodes = scopes as unknown as readonly IAnyStateTreeNode[];
  const live = nodes.length === 0 ? null : projectOf(nodes[0]!);
  if (nodes.some((node) => projectOf(node) !== live)) throw new Error("Trial copies are made of scopes of one project.");
  const copies = new Map<Scope, S>();
  const originals = new Map<Scope, Scope>();
  const trialViews = new OwnedViews();
  const environment: TrialEnvironment = {
    project:
      live == null
        ? null
        : scopeProject(
            {
              namedScopes: () => live.namedScopes.map((entry) => {
                const copy = copies.get(entry.scope);
                return copy == null ? entry : { ...entry, scope: copy };
              }),
              scopeIdOf: (scope) => live.scopeIdOf(originals.get(scope) ?? scope),
              displayNameOf: (id) => live.displayNameOf(id),
              heldScopes: () => live.heldScopes.map((scope) => copies.get(scope) ?? scope),
              inPreview: () => live.inPreview,
              threadRules: () => live.threadRules,
              scopeDependencies: () => live.scopeDependencies,
            },
            trialViews,
          ),
  };
  try {
    for (const scope of new Set(scopes)) {
      const node = scope as unknown as IAnyStateTreeNode;
      const copy = getType(node).create(getSnapshot(node), environment) as S;
      copies.set(scope, copy);
      originals.set(copy, scope);
    }
    return attempt((scope) => {
      const copy = copies.get(scope);
      if (copy == null) throw new Error("A trial copy is asked of a scope it was not made of.");
      return copy;
    });
  } finally {
    for (const copy of copies.values()) destroy(copy as unknown as IAnyStateTreeNode);
    trialViews.end();
  }
}

/**
 * What `attempt` gives, made on `node` itself, a scope or a project of
 * `scopes`; when it throws, every change it made is taken back whole, and so
 * are the views of those scopes it first read, which would otherwise stay
 * kept for keys, such as the ids of items it added, the scopes never came to
 * hold.
 */
export function takenBackOnFailure<Result>(node: IAnyStateTreeNode, scopes: readonly IAnyStateTreeNode[], attempt: () => Result): Result {
  const marks = scopes.map(viewsOf).map((views) => ({ views, mark: views.mark() }));
  const recorder = recordPatches(node);
  let made = false;
  try {
    const result = attempt();
    made = true;
    return result;
  } finally {
    recorder.stop();
    if (!made) {
      recorder.undo();
      for (const { views, mark } of marks) views.endSince(mark);
    }
  }
}

/** A mention candidate as a scope keeps it, with whether an item's text may mention it. */
type ScopeMentionCandidate = MentionCandidate & { mentionableInItemText: boolean };

/** An item a text may mark as mentioned, as the list of items for marked mentions offers and finds it. */
export interface MentionCandidate {
  id: string;
  /** Its code, "Module name/CODE" for an item of another module. */
  code: string;
  /** Its code in its own module, with no module's name. */
  ownCode: string;
  /** The name it is shown by, where its kind gives its items names. */
  name: string | null;
  /** Its name in each form, where its kind gives them: a mention of it then gives one, chosen once the item is. */
  nameForms: NameForms | null;
  /** The names it is found by for a marked mention. */
  foundBy: readonly string[];
  /** Whether it is of the text's own module. */
  ownModule: boolean;
}

/** A listed item as a text of a scope may mark it mentioned. */
function mentionCandidateOf({ id, name, nameForms, foundBy, mentionableInItemText }: ListedItem, codes: { code: string; ownCode: string; ownModule: boolean }): ScopeMentionCandidate {
  return { id, ...codes, name, nameForms, foundBy, mentionableInItemText };
}

/** An item that an item, coverage, impact or marked mention names, of this module or another, as the page names and previews it. */
export interface NamedItem {
  id: string;
  /** The other module, for an item of another module. */
  module: { id: string; name: string } | null;
  code: string;
  /** Its code, or "Module/CODE" for an item of another module, as the page and agents read it. */
  name: string;
  /** How the page shows it: by its name where its kind gives its items names, else as `name`. */
  shownName: string;
  /** Its name in each form a marked mention may show it in, where its kind gives them; null otherwise. */
  nameForms: NameForms | null;
  kind: string;
  /** Its text as it is now, after its kind's prefix. */
  text: string;
  register: string;
  /** The labels of its kind and register, as the definition of its module, or of the product level, gives them. */
  labels: { kind: string; register: string };
  removed: boolean;
  approved: boolean;
  /** Whether it is signable, in its own register in its own scope. */
  signable: boolean;
  /** Whether the scope holding it takes part in the project; one of a scope that does not, such as an archived module, is named and previewed, and never opened. */
  takesPart: boolean;
}

/** How many shares a scope's units fall in for the views of their threads. */
const THREAD_SHARES = 32;

/** The share of the units a unit falls in, by its id. */
function shareOf(unitId: string): number {
  let hash = 0;
  for (let index = 0; index < unitId.length; index += 1) hash = (hash * 31 + unitId.charCodeAt(index)) | 0;
  return (hash >>> 0) % THREAD_SHARES;
}

/** The threads of a unit that has none. */
const NO_THREADS: readonly Thread[] = Object.freeze([]);

/** How the page and agents read an item named: its code, or "Module/CODE" for an item of another module than the one read. */
function itemName(code: string, moduleName: string | null): string {
  return moduleName == null ? code : `${moduleName}/${code}`;
}

/** Whether a name a marked mention gives is one the item it marks goes by: its code as the text's scope shows it, or the name the mention shows, in the form it gives. */
export function isMentionNameOf(item: Pick<NamedItem, "name" | "shownName" | "nameForms">, written: string, form: string | null): boolean {
  return item.name === written || mentionedName(item, form) === written;
}

/** A unit named by the item it is on: the item itself, or its coverage or an impact on it. */
function unitNamed(address: UnitAddress, itemName: string): string {
  switch (address.kind) {
    case "item":
      return itemName;
    case "coverage":
      return `coverage of ${itemName}`;
    case "impact":
      return `impact of ${itemName}`;
  }
}

/** What of a version of an item says what it links to: its content and the links it lists. */
export type LinkingVersion = Pick<ItemVersion, "content" | "references" | "dependencies">;

/** The items a version of an item links to: those it lists, and those it counts as linking to without listing them. */
export interface ItemLinks {
  references: string[];
  countedReferences: string[];
  dependencies: string[];
  countedDependencies: string[];
}

/** An item an out-of-date item references or depends on, and why it makes it out of date. */
export interface OutOfDateCause {
  id: string;
  /** The other module's name, for an item of another module. */
  module: string | null;
  reasons: LinkReason[];
  /** For a changed item, the version the out-of-date item rests on and the current one; null when it rests on no version of it. */
  change: { from: ItemVersion; to: ItemVersion } | null;
}

interface UnitStateBase {
  unitId: string;
  register: string;
  approved: boolean;
  /** Every reason the unit is not approved; empty once approved. */
  reasons: NotApprovedReason[];
  signatureCounts: boolean;
  openThread: Thread | null;
}

export interface ItemState extends UnitStateBase {
  kind: "item";
  itemId: string;
  itemKind: string;
  code: string;
  removed: boolean;
  version: ItemVersion;
  revision: string;
  signature: ItemSignature | null;
  /** The version of each item it references or depends on now. */
  currentBasis: Basis;
  outOfDateCauses: OutOfDateCause[];
  outOfDate: boolean;
  /** What a signature now would record it as, or null when it would record nothing new. */
  signsAs: SignableCategory | null;
}

/** Where a coverage is: the item it covers and the items of its stage referencing that item, by id, whatever its signature and standing. */
export interface CoverageUnit {
  unitId: string;
  itemId: string;
  referencing: string[];
}

/** Where an impact is: the item it is on, as its stage took it in and as it is now, whatever its signature and standing. */
export interface ImpactUnit {
  unitId: string;
  itemId: string;
  before: ItemVersion;
  after: ItemVersion;
}

export interface CoverageState extends UnitStateBase {
  kind: "coverage";
  itemId: string;
  covers: string;
  referencing: string[];
  signature: CoverageSignature | null;
}

export interface ImpactState extends UnitStateBase {
  kind: "impact";
  itemId: string;
  covers: string;
  /** The item as the stage last took it in. */
  before: ItemVersion;
  /** The item as it is now: as it was before its removal, marked as removed, once it is removed. */
  after: ItemVersion;
  signature: ImpactSignature | null;
}

export type UnitState = ItemState | CoverageState | ImpactState;

export interface RegisterSummary {
  register: string;
  /** For a stage, whether it is open; null for a register of another register kind, which is never closed. */
  open: boolean | null;
  progress: RegisterProgress;
  approved: number;
  total: number;
  /** What in it is signable, each item counted once. */
  signable: Record<SignableCategory, number> & { coverages: number; impacts: number };
}

/** One change a writer makes to the spec: an item added, changed or removed. */
export type ItemChange =
  | {
      type: "add";
      /** The id the added item gets, given before the write so its other changes can name it. */
      id: string;
      register: string;
      kind: string;
      content: ItemContent;
      references: string[];
      dependencies: string[];
    }
  | {
      type: "change";
      item: string;
      content?: Partial<ItemContent>;
      references?: string[];
      dependencies?: string[];
    }
  | { type: "remove"; item: string };

/** What a set of changes did, each item by id. */
export interface ChangeOutcome {
  added: string[];
  changed: string[];
  removed: string[];
  unchanged: string[];
}

/** What reordering a register did: whether the order changed, and each code that moved. */
export interface ReorderOutcome {
  reordered: boolean;
  recoded: { id: string; before: string; after: string }[];
}

/** An item as it leaves its module, or the product level, for another: what it holds and the threads on it. */
export interface MovedItem {
  id: string;
  kind: string;
  content: ItemContent;
  dependencies: readonly string[];
  signature: ItemSignature | null;
  threads: readonly Thread[];
}

/** Where items move: another module of the project or the product level, by the id the project gives it, and a register of it holding their kinds. */
export interface MoveTarget {
  scope: string;
  register: string;
}

/**
 * Record, after each action on the tree of `root` that no other action
 * runs, when each register of `scopes` that it made complete became so:
 * a signature, a resolved thread or a write, made on that scope or on
 * another whose items its own rest on. Reading another state in records
 * nothing. Returns the disposer.
 */
export function recordCompletions(root: IAnyStateTreeNode, scopes: () => readonly Scope[]): () => void {
  return addMiddleware(
    root,
    (call, next) => {
      if (call.id !== call.rootId || call.name.startsWith("@")) return next(call);
      const before = scopes().map((scope) => ({ scope, complete: new Set(scope.completeRegisters) }));
      const result = next(call);
      for (const { scope, complete } of before) {
        const reached = scope.completeRegisters.filter((register) => !complete.has(register));
        if (reached.length > 0) scope.recordCompletions(reached);
      }
      return result;
    },
    false,
  );
}

/**
 * Delete each item of `ids` from the project of `scopes`, and forget what any
 * of their stages took in of it. A thread may be in another scope than the
 * item it is on, and an item's code is its position, so every thread keeps
 * what it is on before any item goes.
 */
export function forgetItems(scopes: readonly Scope[], ids: ReadonlySet<string>): void {
  for (const scope of scopes) scope.markThreadsRemoved(ids);
  for (const scope of scopes) scope.forget(ids);
}

/**
 * Delete, in each of `scopes`, each removed item that has left its register
 * and that none of them names any more, as their `namedItems` find names,
 * and forget what any of their stages took in of it.
 */
export function letGoOfUnnamed(scopes: readonly Scope[], kept: ReadonlySet<string> = new Set()): void {
  const named = new Set([...kept, ...scopes.flatMap((scope) => [...scope.namedItems])]);
  forgetItems(scopes, new Set(scopes.flatMap((scope) => scope.leftItems.filter((id) => !named.has(id)))));
}

/** A register's items in the order the page shows them: each of its kinds' items in the order the register holds them. */
export function shownItemOrder<Item extends { kind: string }>(kinds: readonly { kind: string }[], items: readonly Item[]): Item[] {
  return kinds.flatMap(({ kind }) => items.filter((item) => item.kind === kind));
}

/** What an item stores, as its scope holds it. */
export interface StoredItemVersion {
  content: ItemContent;
  references: readonly string[];
  dependencies: readonly string[];
  removed: boolean;
}

/** An item of a scope returned to a version kept elsewhere: its id, its kind and register there, and the version, or null to take it out. */
export interface ItemReturn {
  id: string;
  kind: string;
  register: string;
  version: StoredItemVersion | null;
  /** For an item it brings back, the history it had when it was taken out: when it was added and the versions it had. */
  history?: ItemHistory | null;
}

/** An item to return, with the scope it returns to, or is taken out of. */
export interface ScopedReturn {
  scope: Scope;
  entry: ItemReturn;
}

/** The version of an item as `scope`, by the id its project gives it, holds it. */
export function versionIn(scope: string | null, item: StoredItemVersion): ItemVersion {
  // Frozen: a version never changes once made, so its revision is worked out once.
  return Object.freeze({ scope, content: item.content, references: Object.freeze([...item.references]), dependencies: Object.freeze([...item.dependencies]), removed: item.removed });
}

/** Whether an item has left its register: it is removed, and its removal is signed or it was never signed. */
export function hasLeft(item: { removed: boolean; signature: ItemSignature | null }, revision: string): boolean {
  return item.removed && (item.signature == null || item.signature.covers === revision);
}

/** Whether two bases rest on the same versions of the same items. */
function sameBasis(left: Basis, right: Basis): boolean {
  const entries = Object.entries(right);
  return Object.keys(left).length === entries.length && entries.every(([id, version]) => left[id] != null && revisionOf(left[id]) === revisionOf(version));
}

/** Whether an item linked to differs from the version of it the item linking to it rests on; undefined where there is none. */
function linkedDiffers(restedOn: ItemVersion | undefined, now: ItemVersion | undefined): boolean {
  return (restedOn == null ? null : revisionOf(restedOn)) !== (now == null ? null : revisionOf(now));
}

/** The revision of each version of a basis, by item: what a signature shown records of it. */
function basisRevisions(basis: Basis): [string, string][] {
  return Object.entries(basis)
    .map(([id, version]): [string, string] => [id, revisionOf(version)])
    .sort(([left], [right]) => left.localeCompare(right));
}

function signatureRecord(signer: Signer, covers: string, set: SetBasis | null, at: string | null): SignatureRecord {
  return { signer, at, covers, ...(set == null ? {} : { set }) };
}

/** A unit an agent proposes for the spec owner to sign in one act with others, wherever its project holds it: what a signature on it covered when the agent reviewed it, and what the signature rests on. */
export interface SetUnit {
  unitId: string;
  covers: string;
  basis: SetBasis;
}

/** Why a unit of a set was left unsigned: it changed since the proposal named it, it is not signable, or its register's definition does not let it be signed in a set. */
export type UnsignedReason = "changed" | "not-signable" | "not-in-set";

/** What signing a set did: the units it signed, and each it left unsigned with why. */
export interface SetOutcome {
  signed: string[];
  unsigned: { unitId: string; reason: UnsignedReason }[];
}

/** Whether a value says nothing: no text, no, no entry, or a record whose every field says nothing. */
function isEmptyValue(value: FieldValue | undefined): boolean {
  if (value == null || typeof value === "boolean") return value !== true;
  if (typeof value === "string") return value.trim().length === 0;
  if (Array.isArray(value)) return value.length === 0;
  return Object.values(value as RecordContent).every(isEmptyValue);
}

/** A record's content as stored: every field, text trimmed, an empty text or choice as null, and a record saying nothing as null. */
function normalizedRecord(fields: readonly FieldDefinition[], content: RecordContent): RecordContent {
  return Object.fromEntries(
    fields.map((field): [string, FieldValue] => {
      const value = content[field.name] ?? null;
      switch (field.type) {
        case "items":
          return [field.name, [...chosenItems(value)]];
        case "texts":
          return [field.name, textsValue(value).map((entry) => entry.trim())];
        case "flag":
          return [field.name, value === true];
        case "record": {
          const record = recordValue(value);
          return [field.name, record == null || isEmptyValue(record) ? null : normalizedRecord(field.fields, record)];
        }
        case "one of": {
          // Only the chosen alternative is kept: a one-of holds one field or none.
          const record = recordValue(value);
          const chosen = record == null ? [] : Object.entries(normalizedRecord(field.alternatives, record)).filter(([, alternative]) => !isEmptyValue(alternative));
          return [field.name, chosen.length === 0 ? null : Object.fromEntries(chosen)];
        }
        case "records":
          return [field.name, recordsValue(value).map((record) => normalizedRecord(field.fields, record))];
        case "text": {
          const text = keptMentions(textValue(value).trim());
          return [field.name, text === "" ? null : text];
        }
        case "choice":
        case "module": {
          const text = textValue(value).trim();
          return [field.name, text === "" ? null : text];
        }
      }
    }),
  );
}

/**
 * The model of one module's spec under a workflow: its registers' items, the
 * signatures on them, and the threads on them. Every state the workflow
 * asks about, such as approval, out of date, coverage, impact and
 * completion, is derived here and only here.
 */
export function workflowModuleModel(workflow: Workflow) {
  const model = types
    .model("WorkflowModule", {
      registers: types.optional(registersModel(workflow), {}),
      threads: types.optional(types.frozen<Thread[]>(), []),
    })
    .views((self) => {
      /** This scope, as the instance its views and actions together make it. */
      const thisScope = self as unknown as Scope;

      const views = viewsOf(self);

      /** The project this scope is part of, as `projectOf` finds it. */
      const project = (): ScopeProject | null => projectOf(self);

      /** What another module decides of threads in place of parts of the stage rule; null while the stage rule alone applies. */
      const threadRules = (): ThreadWorkRules | null => project()?.threadRules ?? null;

      /** Whether an open thread keeps the unit or the register it is on from being approved or complete: every one does under the stage rule alone. */
      const blocksWhatItIsOn = (thread: Thread): boolean => threadRules()?.blocksWhatItIsOn(thread.id) ?? true;

      /** What `attempt` gives on a copy of this scope standing in its place in its project, as `withTrialCopies` makes it. */
      function withTrialCopy<Result>(attempt: (copy: Scope) => Result): Result {
        return withTrialCopies([thisScope], (copyOf) => attempt(copyOf(thisScope)));
      }

      /** This scope as its project holds it; null while its project names no scopes, such as while it has no modules. */
      const ownEntry = views.cachedView((): ProjectScope | null => project()?.namedScopes.find(({ scope }) => Object.is(scope, self)) ?? null);

      /** Whether this scope takes part in its project; true for a scope on its own. */
      const takesPart = (): boolean => ownEntry()?.takesPart !== false;

      /** The id its project holds this scope under, as the versions of its items name it; null for a scope of no project. */
      const ownId = views.cachedView((): string | null => project()?.scopeIdOf(thisScope) ?? null);

      /** The scopes taking part in the project other than this one, in page order. */
      const otherScopes = (): ProjectScope[] => project()?.scopes.filter(({ scope }) => !Object.is(scope, self)) ?? [];

      /** The name of the module this is, as the project names it; null for the product level, and while the project has no modules. */
      const ownName = (): string | null => {
        const own = ownEntry();
        return own == null || own.level === ScopeLevel.Product ? null : own.name;
      };

      /** A register as it is stored, as its register kind holds it. */
      const registerNode = (register: string): Register => self.registers[register];

      /** A stage as it is stored; null for a register of another register kind. */
      const stageNode = (register: string): Stage | null => {
        const node = self.registers[register];
        return workflow.storedAsStage<Register, Stage>(register, node) ? node : null;
      };

      /** Every item this scope stores by id, with its register: those in their registers, and the removed items that left them and are kept. */
      const storedIndex = views.cachedView(() => {
        const map = new Map<string, { item: Item; register: string }>();
        for (const register of workflow.registerIds) {
          for (const item of registerNode(register).items) map.set(item.id, { item, register });
        }
        return map;
      });

      /** The version of an item this scope stores. Compared by content, so it stays the very same object while the item is unchanged. */
      const versionById = views.keyedView((id: string): ItemVersion | null => {
        const stored = storedIndex().get(id);
        return stored == null ? null : versionIn(ownId(), stored.item);
      }, comparer.structural);

      /** An item's revision: worked out once for each version, which stays the same object while the item is unchanged. */
      const revisionById = (id: string): string | null => {
        const version = versionById(id);
        return version == null ? null : revisionOf(version);
      };

      /** A register's items: those it stores that have not left it. */
      const itemsOf = views.keyedView((register: string): readonly Item[] => registerNode(register).items.filter((item) => !hasLeft(item, revisionById(item.id)!)), comparer.shallow);

      /** Every item in its register, by id, with that register. */
      const index = views.cachedView(() => {
        const map = new Map<string, { item: Item; register: string }>();
        for (const register of workflow.registerIds) {
          for (const item of itemsOf(register)) map.set(item.id, { item, register });
        }
        return map;
      });

      const locate = (id: string) => index().get(id) ?? null;

      /** Each item's place among the module's items: by register, then as its register holds it. */
      const itemPlaces = views.cachedView(() => new Map([...index().keys()].map((id, place) => [id, place])));

      /** Every item's code in a register, worked out in one pass over it. Compared by content, so a write that leaves the register's items as they were reaches none of its readers. */
      const registerCodes = views.keyedView((register: string): ReadonlyMap<string, string> => workflow.codesOf(itemsOf(register)), comparer.structural);

      /** An item's code; null for one that is not in its register. */
      const codeById = (id: string): string | null => {
        const located = locate(id);
        return located == null ? null : registerCodes(located.register).get(id)!;
      };

      /** Each item this scope stores, with the fingerprint it goes by. */
      const fingerprinted = views.cachedView(() =>
        [...storedIndex().values()].map((stored) => ({ fingerprint: itemFingerprint(stored.item.id, codeById(stored.item.id), versionById(stored.item.id)!), stored })),
      );

      const fingerprintById = views.cachedView(() => new Map(fingerprinted().map(({ fingerprint, stored }) => [stored.item.id, fingerprint])));

      const itemByFingerprint = views.cachedView(() => new Map(fingerprinted().map(({ fingerprint, stored }) => [fingerprint, stored])));

      /** The scope of the project storing an item, whether or not it takes part: this one for its own; null for an id none stores. */
      function storingScope(id: string): Scope | null {
        if (storedIndex().has(id)) return thisScope;
        return project()?.scopeOf(id)?.scope ?? null;
      }

      /** Where an item of the project is in its register: its place, and the scope that holds it, this one for its own items; null for none. */
      function holderOf(id: string): { located: { item: Item; register: string }; scope: Scope } | null {
        const scope = storingScope(id);
        const located = scope?.locate(id) ?? null;
        return scope == null || located == null ? null : { located, scope };
      }

      /** An item of the project, in its register or kept after it left it: this scope's own, or another scope's. */
      function findLinked(id: string): LinkedItem | null {
        const entry = storedIndex().has(id) ? null : (project()?.scopeOf(id) ?? null);
        const scope = entry?.scope ?? thisScope;
        const stored = scope.storedIndex.get(id);
        if (stored == null) return null;
        return { version: scope.versionOf(id)!, kind: stored.item.kind, register: stored.register, scope, takesPart: entry?.takesPart !== false };
      }

      /** The project's entry for `scope` among its scopes other than this one, by whose name this scope names the items of `scope`, "Name/CODE"; null for this scope, whose items go by their codes alone. */
      const otherScopeEntry = (scope: Scope): ProjectScope | null =>
        Object.is(scope, self) ? null : (project()?.namedScopes.find((entry) => Object.is(entry.scope, scope)) ?? null);

      const threadsOfUnit = views.cachedView(() => {
        const map = new Map<string, Thread[]>();
        for (const thread of self.threads) {
          if (thread.unitId != null) map.set(thread.unitId, [...(map.get(thread.unitId) ?? []), thread]);
        }
        return map;
      });

      /**
       * The threads on the units of one share of the units, `share`, by unit:
       * each unit falls in one share by its id. Compared by content, so a
       * message in one unit's thread reaches only what reads a unit of its
       * share, without a view kept for every unit.
       */
      const threadShare = views.keyedView((share: number): ReadonlyMap<string, Thread[]> => {
        const map = new Map<string, Thread[]>();
        for (const [unitId, threads] of threadsOfUnit()) if (shareOf(unitId) === share) map.set(unitId, threads);
        return map;
      }, comparer.structural);

      /** Every thread on a unit, oldest first. */
      const threadsOf = (unitId: string): readonly Thread[] => threadShare(shareOf(unitId)).get(unitId) ?? NO_THREADS;

      function openThreadOf(unitId: string): Thread | null {
        return threadsOf(unitId).find(({ resolution }) => resolution == null) ?? null;
      }

      /** The threads on a register itself, open and resolved, oldest first. */
      const threadsOnRegister = views.keyedView(
        (register: string): Thread[] => self.threads.filter((thread) => thread.unitId == null && thread.register === register),
        comparer.structural,
      );

      /** The items of a register's single kinds, at most one of each, read once for every item that counts them. */
      const singleItems = views.keyedView((register: string): Item[] => itemsOf(register).filter((candidate) => workflow.kind(candidate.kind).single === true), comparer.shallow);

      /** The items of single kinds, `kinds`, that the given registers hold; the workflow lets an item count only single kinds this way. */
      function singleItemsOf(kinds: readonly string[], registers: readonly string[]): string[] {
        return registers.flatMap((register) => singleItems(register).filter((candidate) => kinds.includes(candidate.kind)).map(({ id }) => id));
      }

      /** The items of a basis stage an item counts as referencing without listing them: those its fields choose, and the items of single kinds it references. */
      function derivedReferencesOf(kind: string, content: ItemContent): string[] {
        const single = singleItemsOf(workflow.stageKind(kind)?.referencesSingle ?? [], workflow.basisOfKind(kind));
        return [...new Set([...workflow.chosenReferences(kind, content), ...single])];
      }

      /** Every item a version of an item references: those it counts as referencing, then those it lists, each once. */
      function referencesOfVersion(kind: string, version: { content: ItemContent; references: readonly string[] }): string[] {
        return [...new Set([...derivedReferencesOf(kind, version.content), ...version.references])];
      }

      function referencesOf(item: Item): string[] {
        return referencesOfVersion(item.kind, item);
      }

      /** The item of this scope by which its items may depend on the items of `entry`, a module other than this one, and whether it is removed, as the project's scope dependencies give it; null for none, and for any other scope. */
      function scopeDependencyItem(entry: ProjectScope): { id: string; removed: boolean } | null {
        if (entry.level !== ScopeLevel.Module || Object.is(entry.scope, self)) return null;
        return project()?.scopeDependencies.itemOf(thisScope, entry.id) ?? null;
      }

      /** The item `scopeDependencyItem` gives for each scope that holds one of `ids`. */
      function scopeDependencyItemsFor(ids: readonly string[]): string[] {
        const live = project();
        if (live == null) return [];
        return [
          ...new Set(
            ids.flatMap((id) => {
              const holder = live.scopeOf(id);
              const item = holder == null ? null : scopeDependencyItem(holder);
              return item == null ? [] : [item.id];
            }),
          ),
        ];
      }

      /** The product level, as rules read it; null while there is none. Kept, since whether an item may depend on another asks for it once for each register of each scope. */
      const productLevelReader = views.cachedView((): ModuleReader | null => project()?.scopes.find(({ level }) => level === ScopeLevel.Product)?.scope.reader ?? null);

      /** The modules this scope lets its items depend on, those that take no part in the project now included, as rules read them; kept as `productLevelReader` is. */
      const dependedOnReaders = views.cachedView(
        (): ModuleReader[] => (project()?.namedScopes ?? []).flatMap((entry) => (scopeDependencyItem(entry)?.removed === false ? [entry.scope.reader] : [])),
        comparer.shallow,
      );

      /**
       * The items an item counts as depending on without listing them: those
       * of its own register its fields choose, the items of single kinds it
       * depends on, every item its text marks as mentioned, and, for each of
       * these and of the items it lists, `listed`, that another module holds,
       * the item by which this module depends on that module.
       */
      function derivedDependenciesOf(kind: string, content: ItemContent, register: string, itemId: string | null, listed: readonly string[] = []): string[] {
        const single = singleItemsOf(workflow.kind(kind).dependsOnSingle ?? [], [register]);
        const own = [...workflow.chosenDependencies(kind, content, reader), ...single, ...workflow.mentionedItems(kind, content)];
        return [...new Set([...own, ...scopeDependencyItemsFor([...own, ...listed])])].filter((id) => id !== itemId);
      }

      /** Every item an item depends on: those it counts as depending on, then those it lists, each once. */
      function dependenciesOf(item: Item): string[] {
        const register = storedIndex().get(item.id)?.register;
        const derived = register == null ? [] : derivedDependenciesOf(item.kind, item.content, register, item.id, item.dependencies);
        return [...new Set([...derived, ...item.dependencies])];
      }

      /** The items a version of an item links to, those it lists apart from those it counts as linking to; `itemId` is the item's own id, if it has one. */
      function linksOfVersion(kind: string, version: LinkingVersion, itemId: string | null): ItemLinks {
        const references = [...version.references];
        const dependencies = [...version.dependencies];
        return {
          references,
          countedReferences: derivedReferencesOf(kind, version.content).filter((id) => !references.includes(id)),
          dependencies,
          countedDependencies: derivedDependenciesOf(kind, version.content, workflow.registerOfKind(kind), itemId, dependencies).filter((id) => !dependencies.includes(id)),
        };
      }

      /** Everything a version of an item names: each item it links to, and each module. */
      function linksHeldBy(kind: string, version: LinkingVersion, itemId: string): ReadonlySet<string> {
        return new Set([...Object.values(linksOfVersion(kind, version, itemId)).flat(), ...namedModules(workflow.kind(kind).fields, version.content)]);
      }

      /** Whether an id names an item of another scope that takes no part in the project now, or such a scope itself. */
      function isApart(id: string): boolean {
        if (storedIndex().has(id)) return false;
        const live = project();
        return (live?.scopeOf(id) ?? live?.namedScopes.find((entry) => entry.id === id))?.takesPart === false;
      }

      function linksOf(item: Item): string[] {
        return [...new Set([...referencesOf(item), ...dependenciesOf(item)])];
      }

      /** For every item the items of this module link to, those items, in module order, from what each item holds: no item's state is derived. */
      const linkingItems = views.cachedView((): ReadonlyMap<string, string[]> => {
        const linking = new Map<string, string[]>();
        for (const register of workflow.registerIds) {
          for (const item of itemsOf(register)) {
            for (const link of new Set(linksOf(item))) linking.set(link, [...(linking.get(link) ?? []), item.id]);
          }
        }
        return linking;
      });

      /** The links an item's state rests on: every one but those to items of another scope that takes no part in the project now. */
      function restingLinksOf(item: Item): string[] {
        return linksOf(item).filter((id) => findLinked(id)?.takesPart !== false);
      }

      /**
       * The version of each item an item links to now, of those the project
       * stores. An item of a scope that takes no part in the project keeps the
       * version `restedOn` gives, so that nothing written or signed meanwhile
       * takes in a version of it that nobody was shown.
       */
      function currentBasisOf(item: Item, restedOn: Basis = versionsRestedOn(item)): Basis {
        return Object.fromEntries(
          linksOf(item).flatMap((id) => {
            const linked = findLinked(id);
            const version = linked?.takesPart === false ? restedOn[id] : linked?.version;
            return version == null ? [] : [[id, version]];
          }),
        );
      }

      /**
       * The version of each item an item links to that it rests on: while it
       * is as it was signed, the one it was signed against, however it came to
       * be so again; else the one it was last written against.
       */
      function versionsRestedOn(item: Item): Basis {
        return item.signature != null && item.signature.covers === revisionById(item.id) ? item.signature.basis : item.basis;
      }

      /**
       * Every item this scope's items in their registers, threads and stages
       * name: by a link, a basis, a signature's basis, an impact a stage asks
       * for, or a marked mention in a thread message.
       */
      const namedItems = views.cachedView((): ReadonlySet<string> => {
        const named = new Set<string>();
        for (const { item } of index().values()) {
          for (const id of [...linksOf(item), ...Object.keys(item.basis), ...Object.keys(item.signature?.basis ?? {})]) named.add(id);
        }
        for (const register of workflow.registerIds) {
          for (const { itemId } of impactStates(register)) named.add(itemId);
        }
        for (const thread of self.threads) {
          for (const message of thread.messages) {
            for (const { itemId } of mentionsIn(message.text)) named.add(itemId);
          }
        }
        return named;
      });

      function finish<State extends UnitStateBase>(state: Omit<State, "approved">): State {
        return { ...state, approved: state.reasons.length === 0 } as State;
      }

      /**
       * An item's state. Compared by content, like every unit's state: a unit
       * derived again and found as it was stays the very same object, so a
       * change reaches only what reads the units it changes.
       */
      const itemState = views.keyedView((id: string): ItemState | null => {
        const located = locate(id);
        if (located == null) return null;
        const { item, register } = located;
        const version = versionById(id)!;
        const revision = revisionById(id)!;
        const signatureCounts = item.signature?.covers === revision;
        const basis = versionsRestedOn(item);
        const outOfDateCauses: OutOfDateCause[] = [];
        for (const linkId of restingLinksOf(item)) {
          const linked = findLinked(linkId);
          const reasons: LinkReason[] = [];
          let change: OutOfDateCause["change"] = null;
          if (linked == null || linked.version.removed) {
            reasons.push(LinkReason.Removed);
          } else {
            const restedOn = basis[linkId];
            if (linkedDiffers(restedOn, linked.version)) {
              reasons.push(LinkReason.Changed);
              change = restedOn == null ? null : { from: restedOn, to: linked.version };
            }
            const standing = linked.scope.itemStanding(linkId);
            if (standing?.outOfDate === true) reasons.push(LinkReason.OutOfDate);
            else if (standing?.approved !== true) reasons.push(LinkReason.NotApproved);
          }
          if (reasons.length > 0) outOfDateCauses.push({ id: linkId, module: linked == null ? null : (otherScopeEntry(linked.scope)?.name ?? null), reasons, change });
        }
        const outOfDate = outOfDateCauses.length > 0;
        const openThread = openThreadOf(id);
        const reasons: NotApprovedReason[] = [];
        if (!signatureCounts) reasons.push(NotApprovedReason.NoSignature);
        if (openThread != null && blocksWhatItIsOn(openThread)) reasons.push(NotApprovedReason.OpenThread);
        if (outOfDate) reasons.push(NotApprovedReason.OutOfDate);
        const currentBasis = currentBasisOf(item);
        const signsAs: SignableCategory | null =
          item.signature == null ? SignableCategory.New : !signatureCounts ? SignableCategory.Changed : !sameBasis(basis, currentBasis) ? SignableCategory.OutOfDate : null;
        return finish<ItemState>({
          kind: "item",
          unitId: id,
          itemId: id,
          itemKind: item.kind,
          register,
          code: codeById(id)!,
          removed: item.removed,
          version,
          revision,
          signature: item.signature,
          signatureCounts,
          currentBasis,
          outOfDateCauses,
          outOfDate,
          openThread,
          reasons,
          signsAs,
        });
      }, comparer.structural);

      function itemStanding(id: string): { approved: boolean; outOfDate: boolean } | null {
        const state = itemState(id);
        return state == null ? null : { approved: state.approved, outOfDate: state.outOfDate };
      }

      function outOfDateThrough(itemId: string, linkId: string): boolean {
        const item = locate(itemId)?.item;
        return item != null && restingLinksOf(item).includes(linkId) && linkedDiffers(versionsRestedOn(item)[linkId], findLinked(linkId)?.version);
      }

      /** A register's items that are not removed. */
      const activeItems = views.keyedView((register: string): Item[] => itemsOf(register).filter(({ removed }) => !removed), comparer.shallow);

      /** One unit of those a register's coverages or impacts are derived as, found through one index for the register rather than a view for each unit. */
      function unitOf<State extends UnitStateBase>(kind: "coverage" | "impact", derived: (register: string) => State[]): (unitId: string) => State | null {
        const byUnit = views.keyedView((register: string): ReadonlyMap<string, State> => new Map(derived(register).map((state) => [state.unitId, state])));
        return (unitId) => {
          const address = parseUnitId(unitId);
          if (address.kind !== kind || !workflow.isStage(address.stage)) return null;
          return byUnit(address.stage).get(unitId) ?? null;
        };
      }

      /**
       * The units of a register as derived again, each that is found as it
       * was the very same object as before, so a change reaches only what
       * reads the units it changes: a register's units are kept, not a view
       * for each unit.
       */
      function keptAlike<State extends UnitStateBase>(): (register: string, states: State[]) => State[] {
        const before = new Map<string, ReadonlyMap<string, State>>();
        return (register, states) => {
          const was = before.get(register);
          const now = new Map<string, State>();
          const kept = states.map((state) => {
            const old = was?.get(state.unitId);
            const same = old != null && comparer.structural(old, state) ? old : state;
            now.set(state.unitId, same);
            return same;
          });
          before.set(register, now);
          return kept;
        };
      }
      const keptCoverages = keptAlike<CoverageState>();
      const keptImpacts = keptAlike<ImpactState>();

      /**
       * Where a stage's coverages are: on each item of the stages it builds
       * on that it covers, with the stage's items referencing it, by id; none
       * for a register of another register kind. It reads no unit's standing,
       * so what is worked out from it, such as what a thread's work holds, can
       * decide that standing in turn.
       */
      const coverageUnits = views.keyedView((register: string): CoverageUnit[] => {
        const referencingIndex = new Map<string, string[]>();
        for (const item of activeItems(register)) {
          for (const reference of referencesOf(item)) {
            referencingIndex.set(reference, [...(referencingIndex.get(reference) ?? []), item.id]);
          }
        }
        const stage = workflow.asStage(register);
        if (stage == null || stageNode(register)?.coverages == null) return [];
        return stage.buildsOn.flatMap((basis) =>
          activeItems(basis)
            .filter(({ kind }) => workflow.coveredKinds(stage, basis).includes(kind))
            .map(({ id }) => ({ unitId: coverageUnitId(register, id), itemId: id, referencing: [...(referencingIndex.get(id) ?? [])].sort((left, right) => left.localeCompare(right)) })),
        );
      }, comparer.structural);

      /** A stage's coverages, derived together: each rests on which of the stage's items reference what; none for a register of another register kind. */
      const derivedCoverages = views.keyedView((register: string): CoverageState[] => {
        const stored = stageNode(register)?.coverages;
        if (stored == null) return [];
        return keptCoverages(register, coverageUnits(register).map(({ unitId, itemId, referencing }) => {
          const checked = fingerprint({
            item: [itemId, revisionById(itemId)],
            referencing: referencing.map((id) => [id, revisionById(id)]),
          });
          const signature = stored.get(itemId) ?? null;
          const signatureCounts = signature?.covers === checked;
          const openThread = openThreadOf(unitId);
          const reasons: NotApprovedReason[] = [];
          if (!signatureCounts) reasons.push(NotApprovedReason.NoSignature);
          if (openThread != null && blocksWhatItIsOn(openThread)) reasons.push(NotApprovedReason.OpenThread);
          return finish<CoverageState>({
            kind: "coverage",
            unitId,
            register,
            itemId,
            covers: checked,
            referencing,
            signature,
            signatureCounts,
            openThread,
            reasons,
          });
        }));
      }, comparer.shallow);

      const coverageState = unitOf("coverage", derivedCoverages);
      const coverageStates = derivedCoverages;

      /**
       * Where a stage's impacts are, worked out from what it took in and the
       * threads on it: one on each item that changed since the stage took it
       * in, as the item is now, in whichever scope taking part stores it. A stage
       * holding no item that is not removed asks for none: nothing in it can
       * rely on a change; nor does a register of another register kind. It
       * reads no unit's standing, as `coverageUnits` reads none.
       */
      const impactUnits = views.keyedView((register: string): ImpactUnit[] => {
        const stage = stageNode(register);
        if (stage == null || activeItems(register).length === 0) return [];
        const asked = [...stage.intake.entries()].flatMap(([id, taken]) => {
          const linked = findLinked(id);
          const now = linked?.takesPart === true ? linked.version : null;
          return now == null || revisionOf(now) === revisionOf(taken) ? [] : [{ id, before: taken, after: now }];
        });
        // A signed impact the stage no longer asks for stays, as it was signed, while a thread on it is open, so the thread keeps it from counting as approved.
        const discussed = self.threads.flatMap((thread) => {
          if (thread.resolution != null || thread.register !== register || thread.unitId == null) return [];
          const address = parseUnitId(thread.unitId);
          const signature = stage.impacts.get(address.itemId);
          if (address.kind !== "impact" || signature == null || asked.some(({ id }) => id === address.itemId)) return [];
          return [{ id: address.itemId, before: signature.before, after: signature.after }];
        });
        // In the order of the items they are on, as coverages are; those on items not in their registers last, by id.
        const places = itemPlaces();
        const placeOf = (id: string) => places.get(id) ?? Number.POSITIVE_INFINITY;
        return [...asked, ...discussed]
          .sort((left, right) => placeOf(left.id) - placeOf(right.id) || left.id.localeCompare(right.id))
          .map(({ id, before, after }) => ({ unitId: impactUnitId(register, id), itemId: id, before, after }));
      }, comparer.structural);

      /** The coverages and impacts of a stage whose signature does not count, by id, each with the items through which it does not: those the unit covers now, or its signature recorded, that the signature does not record as they are now. */
      const leftUnsignedThrough = views.keyedView((register: string): ReadonlyMap<string, readonly string[]> => {
        const left = new Map<string, readonly string[]>();
        const stage = stageNode(register);
        if (stage == null) return left;
        for (const { unitId, itemId, referencing } of coverageUnits(register)) {
          const now = new Map([itemId, ...referencing].map((id) => [id, revisionById(id)]));
          const signature = stage.coverages.get(itemId);
          const recorded = new Map((signature == null ? [] : [signature.item, ...signature.referencing]).map(({ id, version }) => [id, revisionOf(version)]));
          const through = [...new Set([...now.keys(), ...recorded.keys()])].filter((id) => now.get(id) !== recorded.get(id));
          if (through.length > 0) left.set(unitId, through);
        }
        for (const { unitId, itemId, after } of impactUnits(register)) {
          if (stage.impacts.get(itemId)?.covers !== revisionOf(after)) left.set(unitId, [itemId]);
        }
        return left;
      }, comparer.structural);

      /** A stage's impacts, derived together, each where `impactUnits` places it, with its signature and standing. */
      const derivedImpacts = views.keyedView((register: string): ImpactState[] => {
        const stage = stageNode(register);
        if (stage == null) return [];
        return keptImpacts(register, impactUnits(register).map(({ unitId, itemId: id, before, after }) => {
          const covers = revisionOf(after);
          const signature = stage.impacts.get(id) ?? null;
          const signatureCounts = signature?.covers === covers;
          const openThread = openThreadOf(unitId);
          const reasons: NotApprovedReason[] = [];
          if (!signatureCounts) reasons.push(NotApprovedReason.NoSignature);
          if (openThread != null && blocksWhatItIsOn(openThread)) reasons.push(NotApprovedReason.OpenThread);
          return finish<ImpactState>({
            kind: "impact",
            unitId,
            register,
            itemId: id,
            covers,
            before,
            after,
            signature,
            signatureCounts,
            openThread,
            reasons,
          });
        }));
      }, comparer.shallow);

      const impactState = unitOf("impact", derivedImpacts);
      const impactStates = derivedImpacts;

      /** Every unit a register asks for: its items, its coverages and its impacts. */
      const registerUnits = views.keyedView(
        (register: string): UnitState[] => [
          ...itemsOf(register).map(({ id }) => itemState(id)!),
          ...coverageStates(register),
          ...impactStates(register),
        ],
        comparer.shallow,
      );

      const registerComplete = views.keyedView((register: string): boolean =>
        (itemsOf(register).length > 0 || !workflow.isStage(register)) &&
        registerUnits(register).every(({ approved }) => approved) &&
        threadsOnRegister(register).every((thread) => thread.resolution != null || !blocksWhatItIsOn(thread)),
      );

      /**
       * The stages a register waits for to be complete: for a stage, those it
       * builds on, directly or through other stages, that are not complete.
       * A register of another register kind waits for none.
       */
      const waitingFor = views.keyedView((register: string): readonly string[] => {
        const stage = workflow.asStage(register);
        return stage == null ? [] : workflow.upstreamStages(stage).filter((upstream) => !registerComplete(upstream));
      }, comparer.shallow);

      /** Whether a register is closed: while it waits for a stage. */
      const isClosed = views.keyedView((register: string): boolean => waitingFor(register).length > 0);

      /** Why a register is closed to `doing` by the stage rule, as the spec owner reads it; null while it is open. */
      function stageClosed(register: string, doing: string): string | null {
        const waiting = waitingFor(register).map((upstream) => workflow.register(upstream).label);
        if (waiting.length === 0) return null;
        return `${workflow.register(register).label} is closed to ${doing} until ${waiting.join(" and ")} ${waiting.length === 1 ? "is" : "are"} complete.`;
      }

      /**
       * Why a register is closed to the messages and the resolution of an
       * open thread, `threadId`, as the project's thread rules say, else by
       * the stage rule; or, for null, to opening a thread in it, on the
       * register itself or on a unit, always by the stage rule. Null while
       * it is open.
       */
      function threadClosed(threadId: string | null, register: string, doing: string): string | null {
        const rules = threadRules();
        return threadId == null || rules == null ? stageClosed(register, doing) : rules.closedToMessages(ownId(), threadId, register);
      }

      /**
       * Why a register is closed to writing an item, `itemId`, or a new one
       * for null: for a write for a thread, `forThread`, as the thread rules
       * say of its writes; for an item a thread's own work holds, as they say
       * of that thread's writes, whoever writes it; else by the stage rule.
       */
      function writeClosed(register: string, itemId: string | null, forThread: string | null): string | UnitText | null {
        const rules = threadRules();
        const holding = forThread ?? (itemId == null ? null : (rules?.holdingThread(itemId) ?? null));
        return rules == null || holding == null ? stageClosed(register, "writing") : rules.closedToWrites(ownId(), holding, register);
      }

      function unitState(unitId: string): UnitState | null {
        const address = parseUnitId(unitId);
        switch (address.kind) {
          case "item":
            return itemState(address.itemId);
          case "coverage":
            return coverageState(unitId);
          case "impact":
            return impactState(unitId);
        }
      }

      /**
       * Whether a unit is signable: its register is not closed, this is not an
       * earlier state shown in a preview, and a signature would record
       * something new. Every offer of a signature, every mark of what is
       * signable and every count of it reads this alone.
       */
      function signable(unitId: string, signedFirst?: ReadonlySet<string>): boolean {
        const state = unitState(unitId);
        if (state == null || project()?.inPreview === true) return false;
        const recordsNew = state.kind === "item" ? state.signsAs != null : !state.signatureCounts;
        return recordsNew && signingClosed(unitId, signedFirst) == null;
      }

      /**
       * Why a unit cannot be signed now, apart from its signature: while this
       * scope takes no part in the project, that; else for an item, that it
       * builds anew on a scope that takes no part in it; else as the
       * thread rules say for a unit a thread's own work holds, else by the
       * stage rule; null when it can. With `signedFirst`, the thread rules
       * take the items it names as signed.
       */
      function signingClosed(unitId: string, signedFirst?: ReadonlySet<string>): string | UnitText | null {
        const state = unitState(unitId);
        if (state == null) return "That no longer exists.";
        if (!takesPart()) return "Its module is archived.";
        if (state.kind === "item" && buildsAnewOnApart(state)) return "It depends on an archived module, so it cannot be signed until that module is brought back or it no longer depends on it.";
        const rules = threadRules();
        if (rules != null && rules.holdingThread(unitId) != null) return rules.closedToSigning(unitId, signedFirst);
        return stageClosed(state.register, "signing");
      }

      /** Whether an item names something of a scope that takes no part in the project now, or that scope, that its last signed version does not name; never a removed one, which builds on nothing. */
      function buildsAnewOnApart({ itemId, itemKind, removed, version, signature }: ItemState): boolean {
        if (removed) return false;
        const apart = [...linksHeldBy(itemKind, version, itemId)].filter(isApart);
        if (apart.length === 0) return false;
        const signed = signature == null ? null : linksHeldBy(itemKind, signature.version, itemId);
        return apart.some((id) => signed?.has(id) !== true);
      }

      /** Whether a unit is signable, once the items of `signedFirst` are signed if given, and its register's definition lets units like it be signed in a set: items, or coverages and impacts. */
      function signableInSet(unitId: string, signedFirst?: ReadonlySet<string>): boolean {
        if (!signable(unitId, signedFirst)) return false;
        const state = unitState(unitId)!;
        const allowed = workflow.register(state.register).signedInSet;
        return state.kind === "item" ? allowed.items : allowed.coveragesAndImpacts;
      }

      /**
       * The reasons a signature now would settle; none unless the unit is
       * signable. Signing a removed item makes it leave its register,
       * settling every reason.
       * Signing an item rebases it on the current versions of its links, so
       * out of date settles only when every cause is a change, and never
       * while a link is removed, unapproved or out of date itself.
       */
      function signatureSettles(unitId: string): NotApprovedReason[] {
        const state = unitState(unitId);
        if (state == null || !signable(unitId)) return [];
        if (state.kind !== "item") return [NotApprovedReason.NoSignature];
        if (state.removed) return state.reasons;
        const onlyChanges = state.outOfDateCauses.every(({ reasons }) => reasons.every((reason) => reason === LinkReason.Changed));
        return state.reasons.filter((reason) => reason === NotApprovedReason.NoSignature || (reason === NotApprovedReason.OutOfDate && onlyChanges));
      }

      /**
       * What a signature given now on a unit would cover, as one text: what
       * the signer is shown. The page sends the one it showed with a
       * signature, so a signature never covers what the signer did not see.
       */
      function signingCovers(unitId: string): string | null {
        const state = unitState(unitId);
        if (state == null) return null;
        switch (state.kind) {
          case "item":
            return `${state.revision} ${JSON.stringify(basisRevisions(state.currentBasis))}`;
          case "coverage":
          case "impact":
            return state.covers;
        }
      }

      const modulesAmong = (scopes: readonly ProjectScope[] = []): ModuleReader[] => scopes.filter(({ level }) => level === ScopeLevel.Module).map(({ scope }) => scope.reader);

      /** The module as a kind's rules and displays read it. */
      const reader: ModuleReader = {
        item: (id) => {
          const located = locate(id);
          return located == null ? null : readItem(located.item);
        },
        linked: (id) => storingScope(id)?.reader.item(id) ?? null,
        itemsOf: (kind) => {
          if (!workflow.isKind(kind)) return [];
          return activeItems(workflow.registerOfKind(kind)).filter((item) => item.kind === kind).map(readItem);
        },
        get level() {
          return ownEntry()?.level ?? ScopeLevel.Module;
        },
        get productLevel() {
          return productLevelReader();
        },
        get id() {
          return ownId();
        },
        get modules() {
          return modulesAmong(project()?.scopes);
        },
        get heldModules() {
          return modulesAmong(project()?.namedScopes);
        },
        dependsOn: (module) => dependedOnReaders().includes(module),
      };

      function readItem(item: Item): ReadItem {
        return {
          id: item.id,
          kind: item.kind,
          code: codeById(item.id)!,
          content: item.content,
          references: referencesOf(item),
          get text() {
            return shownText(item.kind, item.content);
          },
          get shownName() {
            return workflow.nameOf(item.kind, shownParts(item.kind, item.content)) ?? codeById(item.id)!;
          },
          get nameForms() {
            return workflow.nameFormsOf(item.kind, shownParts(item.kind, item.content));
          },
        };
      }

      /** A chosen item, of this module or another scope, by the field its items field shows, or by its code when that is empty. */
      function chosenName(field: FieldDefinition | undefined, id: string): string {
        const linked = findLinked(id);
        if (linked == null) return REMOVED_ITEM;
        const shown = field?.type === "items" ? textValue(linked.version.content[field.shows]) : "";
        if (shown !== "") return shown;
        return linked.scope.codeOf(id) ?? REMOVED_ITEM;
      }

      /** A module of the project by its current name, archived ones included, from its id; "" for none, and the id itself for one the project does not hold. */
      function moduleName(id: string): string {
        if (id === "") return "";
        return project()?.displayNameOf(id) ?? id;
      }

      function shownParts(kind: string, content: ItemContent): ShownParts {
        const definition = workflow.kind(kind);
        const field = (name: string) => definition.fields.find((candidate) => candidate.name === name);
        return {
          content,
          module: reader,
          text: (name) => (field(name)?.type === "module" ? moduleName(textValue(content[name])) : textValue(content[name])),
          names: (name) => chosenItems(content[name]).map((id) => chosenName(field(name), id)),
        };
      }

      /** The items each of a kind's own items fields chooses, a one-of's alternative among them, each by its code and its shown name. */
      function chosenOf(kind: string, content: ItemContent): { label: string; items: { id: string; code: string | null; name: string }[] }[] {
        return ownFieldValues(workflow.kind(kind).fields, content)
          .flatMap(({ field, value }) => (field.type === "items" ? [{ field, value }] : []))
          .map(({ field, value }) => ({
            label: field.label,
            items: chosenItems(value).map((id) => ({ id, code: codeById(id), name: chosenName(field, id) })),
          }))
          .filter(({ items }) => items.length > 0);
      }

      /** An item's content as its kind displays it, without the kind's prefix. */
      function displayOf(kind: string, content: ItemContent): string {
        return workflow.kind(kind).display(shownParts(kind, content));
      }

      /** An item's content as every view of it shows it: its kind's prefix, if any, then its display. */
      function shownText(kind: string, content: ItemContent): string {
        const prefix = workflow.prefixOf(kind);
        const display = displayOf(kind, content);
        return prefix == null ? display : `${prefix} ${display}`;
      }

      /** The marks an item's content shows beside it. */
      function marksOf(kind: string, content: ItemContent): string[] {
        return workflow.kind(kind).marks?.(shownParts(kind, content)) ?? [];
      }

      return {
        /** The workflow this scope follows. */
        get workflow(): Workflow {
          return workflow;
        },
        /** Whether this scope takes part in its project; true for a scope on its own. */
        get takesPart(): boolean {
          return takesPart();
        },
        /** The project this scope is part of; null for a scope on its own. */
        get project(): ScopeProject | null {
          return project();
        },
        withTrialCopy,
        /** The scopes taking part in the project other than this one, in page order. */
        get otherScopes(): ProjectScope[] {
          return otherScopes();
        },
        /** Every scope its project holds, archived modules included; this one alone for a scope of no project. */
        get heldScopes(): readonly Scope[] {
          return project()?.heldScopes ?? [thisScope];
        },
        ownName,
        itemsOf,
        activeItems,
        registerNode,
        stageNode,
        /** Each item it stores by id, with its register: those in their registers, and the removed items that left them and are kept. */
        get storedIndex(): ReadonlyMap<string, { item: Item; register: string }> {
          return storedIndex();
        },
        /** Every item its items in their registers, threads and stages name. */
        get namedItems(): ReadonlySet<string> {
          return namedItems();
        },
        /** The removed items it keeps after they left their registers, by id. */
        get leftItems(): string[] {
          return [...storedIndex().keys()].filter((id) => !index().has(id));
        },
        locate,
        /** The fingerprint an item it stores goes by; null for an item it does not store. */
        fingerprintOf: (id: string): string | null => fingerprintById().get(id) ?? null,
        /** The item it stores, with its register, that goes by a fingerprint; null when none does. */
        itemWithFingerprint: (fingerprint: string): { item: Item; register: string } | null => itemByFingerprint().get(fingerprint) ?? null,
        holderOf,
        findLinked,
        otherScopeEntry,
        referencesOf,
        referencesOfVersion,
        dependenciesOf,
        /** Everything an item names now, each item it references or depends on and each module: what a change may keep, whether still there or gone. */
        heldLinks: (item: Item): ReadonlySet<string> => linksHeldBy(item.kind, item, item.id),
        linksHeldBy,
        isApart,
        restingLinks: restingLinksOf,
        derivedDependenciesOf,
        scopeDependencyItem,
        moduleName,
        linksOfVersion,
        /** The module as a kind's rules and displays read it. */
        get reader(): ModuleReader {
          return reader;
        },
        shownParts,
        shownText,
        displayOf,
        chosenOf,
        marksOf,
        /** The text of an item it stores as it is now. */
        textOf(id: string): string {
          const stored = storedIndex().get(id);
          return stored == null ? "" : shownText(stored.item.kind, stored.item.content);
        },
        codeOf: (id: string) => codeById(id),
        revisionOf: (id: string) => revisionById(id),
        /** The version of an item it stores; null for one it does not store. */
        versionOf: (id: string): ItemVersion | null => versionById(id),
        itemState,
        itemStanding,
        coverageStates,
        impactStates,
        coverageUnits,
        impactUnits,
        leftUnsignedThrough,
        outOfDateThrough,
        registerUnits,
        /** Whether a register holds an item. */
        holdsItems: (register: string) => itemsOf(register).length > 0,
        registerComplete,
        waitingFor,
        isClosed,
        stageClosed,
        threadClosed,
        writeClosed,
        /** Whether an open thread keeps the unit or the register it is on from being approved or complete. */
        blocksWhatItIsOn,
        unitState,
        signable,
        signingClosed,
        signableInSet,
        signatureSettles,
        signingCovers,
        openThreadOf,
        currentBasisOf,
        versionsRestedOn,
        threadsOf,
        threadsOnRegister,
        linkingItems,
        /** Every item of the module, in register order. */
        get allItems(): Item[] {
          return workflow.registerIds.flatMap((register) => [...itemsOf(register)]);
        },
      };
    })
    .views((self) => {
      const views = viewsOf(self);
      const thisScope = self as unknown as Scope;

      const progress = (register: string): RegisterProgress => {
        if (self.registerComplete(register)) return "complete";
        return self.holdsItems(register) ? "in-progress" : "empty";
      };

      /**
       * The items of this module out of date because of `id`, which may be of
       * another module: of the items linking to it, those whose state names
       * it as a cause. Compared by content, so a change elsewhere in the
       * module that leaves this list as it was renders nothing that shows it.
       */
      const outOfDateBecauseOf = views.keyedView(
        (id: string): string[] =>
          (self.linkingItems().get(id) ?? []).filter((dependent) => self.itemState(dependent)?.outOfDateCauses.some((cause) => cause.id === id) === true),
        comparer.structural,
      );

      /** The stages that build on this item's register and cover its kind, where no item references it. */
      const stagesNotReferencing = views.keyedView((id: string): string[] => {
        const located = self.locate(id);
        if (located == null || located.item.removed) return [];
        return workflow
          .coveringStages(located.item.kind)
          .filter((register) => self.coverageStates(register).find(({ itemId }) => itemId === id)?.referencing.length === 0);
      }, comparer.structural);

      /** One of this scope's items as every scope names it, apart from which scope holds it; null for one it does not hold. */
      function ownItem(id: string): OwnItem | null {
        const located = self.locate(id);
        if (located == null) return null;
        const { item, register } = located;
        return {
          code: self.codeOf(id)!,
          name: workflow.nameOf(item.kind, self.shownParts(item.kind, item.content)),
          nameForms: workflow.nameFormsOf(item.kind, self.shownParts(item.kind, item.content)),
          kind: item.kind,
          text: self.textOf(id),
          register,
          labels: { kind: workflow.kind(item.kind).label, register: workflow.registerLabelIn(register, self.ownName()) },
          removed: item.removed,
          approved: self.itemStanding(id)?.approved === true,
          signable: self.signable(id),
        };
      }

      /** Every item of this scope in its register, in page order, as another scope lists it. */
      const listedItems = views.cachedView((): ListedItem[] =>
        self.allItems.map(({ id, kind, content, removed }) => ({
          id,
          code: self.codeOf(id)!,
          register: self.locate(id)!.register,
          kind,
          name: workflow.nameOf(kind, self.shownParts(kind, content)),
          nameForms: workflow.nameFormsOf(kind, self.shownParts(kind, content)),
          foundBy: workflow.foundNamesOf(kind, self.shownParts(kind, content)),
          mentionableInItemText: workflow.mentionableInItemText(kind),
          removed,
        })),
      );

      /**
       * Whether an item of `register` in this scope may depend on an item in
       * `place`, a register of this scope, of another module or of the
       * product level: as the register kind of its register says, and only as it says.
       */
      function mayDependOn(register: string, place: { register: string; scope: Scope }): boolean {
        return workflow.mayDependOn(register, self.reader, { register: place.scope.workflow.register(place.register), scope: place.scope.reader });
      }

      /** The scopes whose items a new link may name: this one first, then each other in page order. */
      const linkableScopes = (): Scope[] => [thisScope, ...self.otherScopes.map(({ scope }) => scope)];

      /**
       * The registers of each scope an item of `register` may depend on an
       * item in. Whether it may turns on the other item's scope and register
       * alone, so it is asked once for each, and no list of the project's
       * items is kept for every scope and register.
       */
      const dependablePlaces = views.keyedView((register: string): ReadonlyMap<Scope, ReadonlySet<string>> => {
        const places = new Map<Scope, ReadonlySet<string>>();
        for (const scope of linkableScopes()) {
          const registers = new Set(scope.workflow.registerIds.filter((place) => mayDependOn(register, { register: place, scope })));
          if (registers.size > 0) places.set(scope, registers);
        }
        return places;
      });

      /**
       * The registers of each scope holding what a unit of `register` may
       * rest on directly, by the links its items may have, whether or not one
       * has such a link now: the stages it builds on, directly or through
       * other stages, since its impacts are on items of any of them; the
       * registers its items may depend on an item in; and, where another
       * module holds one of those, the register of this scope holding the
       * item by which it may depend on that module, which an item depending
       * on that module's items counts as depending on too.
       */
      const restablePlaces = views.keyedView((register: string): ReadonlyMap<Scope, ReadonlySet<string>> => {
        const places = new Map(dependablePlaces(register));
        const stage = workflow.asStage(register);
        const own = new Set([...(places.get(thisScope) ?? []), ...(stage == null ? [] : workflow.upstreamStages(stage))]);
        for (const entry of self.otherScopes) {
          const item = places.has(entry.scope) ? self.scopeDependencyItem(entry) : null;
          if (item != null) own.add(self.storedIndex.get(item.id)!.register);
        }
        return places.set(thisScope, own);
      });

      /** Whether an item of `register` may name `id` as a dependency: an item of this module, another or the product level, not removed. */
      function isDependable(register: string, id: string): boolean {
        for (const [scope, registers] of dependablePlaces(register)) {
          const located = scope.locate(id);
          if (located != null) return !located.item.removed && registers.has(located.register);
        }
        return false;
      }

      /** Every item a new link of an item of a register may name as a dependency, of this module, another or the product level. */
      const dependableItems = views.keyedView(
        (register: string): string[] => {
          const places = dependablePlaces(register);
          return linkableScopes().flatMap((scope) => {
            const registers = places.get(scope);
            return registers == null ? [] : scope.listedItems().filter((listed) => !listed.removed && registers.has(listed.register)).map(({ id }) => id);
          });
        },
        comparer.structural,
      );

      /**
       * The items an items field of an item of `register` may choose: those
       * of its kind a new link may name, of this scope, and, for a field that
       * chooses beyond its own scope, of other scopes when the item may
       * depend on them.
       */
      function choosableItems(register: string, field: ItemsFieldDefinition): string[] {
        const places = field.otherScopesToo === true ? dependablePlaces(register) : null;
        return linkableScopes().flatMap((scope) => {
          const own = Object.is(scope, thisScope);
          const registers = own ? null : places?.get(scope);
          if (!own && registers == null) return [];
          return scope.listedItems().filter((listed) => !listed.removed && listed.kind === field.of && (registers?.has(listed.register) ?? true)).map(({ id }) => id);
        });
      }

      /**
       * Why an item of `kind` may not list a reference among its references,
       * as a clause; null when it may. It lists only items of a stage its
       * register builds on, none removed, of no kind it chooses
       * through a field, counts as referencing or never references; one it
       * `held` before is refused only for its kind.
       */
      function referenceRefusal(kind: string): (reference: string, held: boolean) => string | null {
        const definition = workflow.kind(kind);
        const stageKind = workflow.stageKind(kind);
        const basis = workflow.basisOfKind(kind);
        return (reference, held) => {
          const located = self.locate(reference);
          if (located == null) return held ? null : "it is not an item of this module";
          const referenced = workflow.kind(located.item.kind);
          const field = itemsFields(definition.fields).find((candidate) => candidate.of === located.item.kind);
          if (field != null) return `a ${definition.label.toLowerCase()} names its ${referenced.plural.toLowerCase()} in ${field.label} instead, and counts as referencing them`;
          if ((stageKind?.referencesSingle ?? []).includes(located.item.kind)) return "it counts as referencing it already, so leave it out";
          if ((stageKind?.mayNotReference ?? []).includes(located.item.kind)) return `a ${definition.label.toLowerCase()} references no ${referenced.label.toLowerCase()}`;
          if (held) return null;
          if (basis.length === 0) return `${workflow.register(workflow.registerOfKind(kind)).label} builds on no stage`;
          if (!basis.includes(located.register)) return `it is not in ${basis.map((id) => workflow.register(id).label).join(" or ")}`;
          return located.item.removed ? "it is removed" : null;
        };
      }

      /** The items an item of `kind` may list among its references, as `referenceRefusal` refuses none of them. */
      const listableReferences = views.keyedView((kind: string): string[] => {
        const refusal = referenceRefusal(kind);
        return workflow
          .basisOfKind(kind)
          .flatMap((basis) => self.itemsOf(basis).map(({ id }) => id))
          .filter((id) => refusal(id, false) == null);
      }, comparer.structural);

      /**
       * Why an item of `kind` in `register`, `itemId` or a new one for null,
       * with `content`, may not list an item among its dependencies, as a
       * clause; null when it may as far as its kind and content go. It lists
       * none it counts as depending on, and none an items field of it could
       * choose, which it names in that field instead. Whether it may depend on
       * the item at all, `dependencyProblems` says.
       */
      function dependencyRefusal(kind: string, register: string, content: ItemContent, itemId: string | null): (dependency: string) => string | null {
        const definition = workflow.kind(kind);
        const counted = new Set(self.derivedDependenciesOf(kind, content, register, itemId));
        const fieldChoosing = new Map(itemsFields(definition.fields).flatMap((field) => choosableItems(register, field).map((id) => [id, field] as const)));
        return (dependency) => {
          if (counted.has(dependency)) return "it counts as depending on it already, so leave it out";
          const field = fieldChoosing.get(dependency);
          return field == null ? null : `a ${definition.label.toLowerCase()} names its ${workflow.kind(field.of).plural.toLowerCase()} in ${field.label} instead, and counts as depending on them`;
        };
      }

      /**
       * The items an item of `kind` in `register`, `itemId` or a new one for
       * null, with `content`, may list among its dependencies: those it may
       * depend on, other than itself and those `dependencyRefusal` refuses.
       */
      function listableDependencies(kind: string, register: string, content: ItemContent, itemId: string | null): string[] {
        const refusal = dependencyRefusal(kind, register, content, itemId);
        return dependableItems(register).filter((id) => id !== itemId && refusal(id) == null);
      }

      /**
       * Every item a text of this module may mark as mentioned, of this
       * module in page order, then of each other in module order and page
       * order, none whose removal is signed; with whether an item's text
       * may mention it.
       */
      const mentionCandidates = views.cachedView((): ScopeMentionCandidate[] => [
        ...ownMentionCandidates(),
        ...self.otherScopes.flatMap((linked) => linked.scope.mentionCandidatesAs(linked.name)),
      ]);

      /** This scope's items as its own texts mark them mentioned, by their codes alone. */
      const ownMentionCandidates = views.cachedView((): ScopeMentionCandidate[] =>
        listedItems().map((item) => mentionCandidateOf(item, { code: item.code, ownCode: item.code, ownModule: true })),
      );

      /**
       * This scope's items as the texts of another scope mark them mentioned,
       * where the project names this scope `moduleName`. Made once for the
       * name, whichever scope reads them, rather than once for each scope.
       */
      const mentionCandidatesAs = views.keyedView((moduleName: string): ScopeMentionCandidate[] =>
        listedItems().map((item) => mentionCandidateOf(item, { code: itemName(item.code, moduleName), ownCode: item.code, ownModule: false })),
      );

      /** Whether an item's text in `register`, of `itemId` or a new item for null, may mark `id` as mentioned: an item of a kind item text may mention, that the item may depend on, other than itself. */
      function mayMentionInItemText(register: string, itemId: string | null, id: string): boolean {
        if (id === itemId || !isDependable(register, id)) return false;
        const holder = linkableScopes().find((scope) => scope.locate(id) != null);
        return holder != null && holder.workflow.mentionableInItemText(holder.locate(id)!.item.kind);
      }

      /** The items an item's text in a register may mark as mentioned, an item's own among them: of kinds item text may mention, that the item may depend on. */
      const itemTextMentionCandidates = views.keyedView(
        (register: string): MentionCandidate[] =>
          mentionCandidates()
            .filter(({ id, mentionableInItemText }) => mentionableInItemText && isDependable(register, id))
            .map(({ mentionableInItemText: _mentionable, ...candidate }) => candidate),
        comparer.structural,
      );

      /**
       * Every unit a register shows, in the order its tabs show them: its items
       * as `shownItemOrder` orders them, then the register's coverages and
       * impacts.
       */
      const unitsInShownOrder = views.keyedView((register: string): UnitState[] => {
        const items = shownItemOrder(workflow.register(register).kinds, self.itemsOf(register)).map(({ id }) => self.itemState(id)!);
        return [...items, ...self.coverageStates(register), ...self.impactStates(register)];
      }, comparer.shallow);

      return {
        registerProgress: progress,
        unitsInShownOrder,
        /** The unit a signature moves the focus to, once given; null when no unit is left to move to. */
        unitAfterSigning({ from, shownBefore }: SignatureFocusMove): string | null {
          const index = shownBefore.indexOf(from);
          return [...shownBefore.slice(index + 1), ...shownBefore.slice(0, Math.max(index, 0))].find((unitId) => self.signable(unitId)) ?? null;
        },
        outOfDateBecauseOf,
        /** Every item of this module or another that references or depends on `id` and is out of date because of it. */
        dependentsOutOfDate(id: string): { id: string; module: string | null; code: string }[] {
          return [
            ...outOfDateBecauseOf(id).map((dependent) => ({ id: dependent, module: null, code: self.codeOf(dependent)! })),
            ...self.otherScopes.flatMap((module) =>
              module.scope.outOfDateBecauseOf(id).map((dependent) => ({
                id: dependent,
                module: module.name,
                code: module.scope.codeOf(dependent) ?? dependent,
              })),
            ),
          ];
        },
        stagesNotReferencing,
        registerSummary(register: string): RegisterSummary {
          const units = self.registerUnits(register);
          const signable = { [SignableCategory.New]: 0, [SignableCategory.Changed]: 0, [SignableCategory.OutOfDate]: 0, coverages: 0, impacts: 0 };
          for (const unit of units) {
            if (!self.signable(unit.unitId)) continue;
            if (unit.kind === "item") signable[unit.signsAs!] += 1;
            else signable[unit.kind === "coverage" ? "coverages" : "impacts"] += 1;
          }
          return {
            register,
            open: workflow.isStage(register) ? !self.isClosed(register) : null,
            progress: progress(register),
            approved: units.filter(({ approved }) => approved).length,
            total: units.length,
            signable,
          };
        },
        /** Whether every register of the module is complete. */
        get isComplete(): boolean {
          return workflow.registerIds.every((register) => self.registerComplete(register));
        },
        /** Every register that is complete. */
        get completeRegisters(): string[] {
          return workflow.registerIds.filter((register) => self.registerComplete(register));
        },
        /**
         * Items as they would leave this scope for another, with the threads
         * on them; throws why they cannot leave, all or none. An item of a
         * closed register, a removed item, one that references items, and
         * one another item references stay.
         */
        leaving(ids: readonly string[]): MovedItem[] {
          const problems = ids.flatMap((id) => {
            const located = self.locate(id);
            if (located == null) return [unitText`There is no item ${id}.`];
            // An item that leaves is named by its code here, as a refusal names an item it links to.
            const named = (other: string): NamedUnit => ({ scopeId: self.reader.id ?? "", unitId: other, label: self.codeOf(other)! });
            const name = named(id);
            if (self.isClosed(located.register)) return [unitText`${name} is in ${workflow.register(located.register).label}, which is closed until the stages it builds on are complete.`];
            if (located.item.removed) return [unitText`${name} is removed.`];
            if (located.item.references.length > 0 || self.referencesOf(located.item).length > 0) return [unitText`${name} references items of its module, which it cannot keep elsewhere.`];
            const referencing = (self.linkingItems().get(id) ?? []).filter((other) => self.referencesOf(self.locate(other)!.item).includes(id));
            return referencing.length === 0 ? [] : [unitText`${name} is referenced by ${joinedUnitText(referencing.map(named), ", ")}.`];
          });
          if (problems.length > 0) throw new UserFacingError(joinedUnitText(problems, "\n"));
          return ids.map((id) => {
            const { item } = self.locate(id)!;
            return { id, kind: item.kind, content: item.content, dependencies: [...item.dependencies], signature: item.signature, threads: self.threads.filter(({ unitId }) => unitId === id) };
          });
        },
        /** The register's threads, open and resolved, oldest first, including those whose unit is gone. */
        threadsOfRegister(register: string): Thread[] {
          return self.threads.filter((thread) => thread.register === register);
        },
        /** When a complete register last became complete; null while it is not complete, or while that is unknown. */
        registerCompletedAt(register: string): string | null {
          return self.registerComplete(register) ? self.registerNode(register).completedAt : null;
        },
        ownItem,
        /** Every item of this scope in its register, in page order. */
        listedItems: () => listedItems(),
        mayDependOn,
        restablePlaces,
        dependableItems,
        choosableItems,
        referenceRefusal,
        listableReferences,
        dependencyRefusal,
        listableDependencies,
        /**
         * Each item of this scope, other than `ids`, that depends on one of
         * `ids` and that the register kind of its register would not let depend on it
         * once it is in `place`, with the item it depends on.
         */
        dependentsRefusing(ids: readonly string[], place: { register: string; scope: Scope }): { dependent: string; on: string }[] {
          const moving = new Set(ids);
          return ids.flatMap((id) =>
            (self.linkingItems().get(id) ?? []).flatMap((dependent) => {
              const located = self.locate(dependent);
              if (located == null || moving.has(dependent) || !self.dependenciesOf(located.item).includes(id)) return [];
              return mayDependOn(located.register, place) ? [] : [{ dependent, on: id }];
            }),
          );
        },
        /**
         * Every item a thread message of this module may mention: this
         * module's items in page order, then each other module's in module
         * order and page order; none whose removal is signed.
         */
        get messageMentionCandidates(): MentionCandidate[] {
          return mentionCandidates();
        },
        /** The items the text of an item of `register`, `itemId` or a new one for null, may mark as mentioned. */
        itemTextMentionCandidates(register: string, itemId: string | null): MentionCandidate[] {
          const candidates = itemTextMentionCandidates(register);
          return itemId == null ? candidates : candidates.filter(({ id }) => id !== itemId);
        },
        mentionCandidatesAs,
        mayMentionInItemText,
        /** How the page and agents read an item of this module or another named, by its code, "Module/CODE" for an item of another module; null once it no longer exists. */
        itemNameOf(id: string): string | null {
          const holder = self.holderOf(id);
          return holder == null ? null : itemName(holder.scope.codeOf(id)!, self.otherScopeEntry(holder.scope)?.name ?? null);
        },
        /** An item that an item, coverage or impact of this module, or a marked mention in its threads or item text, names, of this module or another; null once it no longer exists. */
        namedItem(id: string): NamedItem | null {
          const holder = self.holderOf(id);
          if (holder == null) return null;
          const { name: givenName, ...item } = holder.scope.ownItem(id)!;
          const other = self.otherScopeEntry(holder.scope);
          const name = itemName(item.code, other?.name ?? null);
          return { ...item, id, module: other == null ? null : { id: other.id, name: other.name }, name, shownName: givenName ?? name, takesPart: holder.scope.takesPart };
        },
      };
    })
    .views((self) => ({
      /** How the page shows an item of this module or another: by its name where its kind gives its items names, else by its code; null once it no longer exists. */
      shownNameOf(id: string): string | null {
        return self.namedItem(id)?.shownName ?? null;
      },
      /** A text with each marked mention as it shows its item, for where the text shows as plain words, such as an option to find by typing. */
      readableText(text: string): string {
        return replaceMentions(text, ({ itemId, form }) => {
          const named = self.namedItem(itemId);
          return named == null ? REMOVED_ITEM : mentionedName(named, form);
        });
      },
      /** What a removed item of this scope that left its register said: as this scope keeps it, or once it is no longer kept, as a thread on it keeps it; null for none. */
      removedItemText(itemId: string): string | null {
        if (self.storedIndex.has(itemId) && self.locate(itemId) == null) return self.textOf(itemId);
        return self.threads.find((thread) => thread.removedUnit != null && thread.unitId != null && parseUnitId(thread.unitId).itemId === itemId)?.removedUnit?.text ?? null;
      },
      /** A unit as the page shows it: an item by its name, a coverage or an impact by the item it is on. */
      unitShownLabel(unitId: string): string {
        const address = parseUnitId(unitId);
        const named = self.namedItem(address.itemId);
        return unitNamed(address, named != null ? named.shownName : (self.threads.find((thread) => thread.unitId === unitId)?.removedUnit?.name ?? REMOVED_ITEM));
      },
      /** A unit as agents read it and kept records name it: an item by its code, a coverage or an impact by the item it is on. */
      unitLabel(unitId: string): string {
        const address = parseUnitId(unitId);
        return unitNamed(address, self.itemNameOf(address.itemId) ?? self.threads.find((thread) => thread.unitId === unitId)?.removedUnit?.name ?? REMOVED_ITEM);
      },
    }))
    .views((self) => ({
      /** How refusals and agents name an item a link holds: by its code, "Module/CODE" for an item of another scope; once it is gone, by what it said, or by the code it had. */
      linkName(id: string): string {
        const said = [self, ...(self.project?.namedScopes ?? []).map(({ scope }) => scope)].map((scope) => scope.removedItemText(id)).find((text) => text != null);
        return self.itemNameOf(id) ?? said ?? self.unitLabel(id);
      },
      /** A unit as a text naming it holds it: shown as its chip on the page, read by `unitLabel` elsewhere. */
      namedUnit(unitId: string): NamedUnit {
        return { scopeId: self.reader.id ?? "", unitId, label: self.unitLabel(unitId) };
      },
    }))
    .views((self) => ({
      /** An item a link holds as a text naming it holds it: shown as its chip on the page, read by `linkName` elsewhere. */
      namedLink(id: string): NamedUnit {
        return { ...self.namedUnit(id), label: self.linkName(id) };
      },
      /** A text with each marked mention as the item it names, shown as its chip on the page, read as `readableText` reads it elsewhere. */
      namedText(text: string): UnitText {
        const parts: (string | NamedUnit)[] = [];
        let last = 0;
        for (const { start, end, itemId, form } of mentionsIn(text)) {
          const named = self.namedItem(itemId);
          parts.push(text.slice(last, start), { ...self.namedUnit(itemId), label: named == null ? REMOVED_ITEM : mentionedName(named, form) });
          last = end;
        }
        parts.push(text.slice(last));
        return joinedUnitText(parts, "");
      },
    }))
    .views((self) => ({
      /**
       * What is wrong with each marked mention a text holds, one line each:
       * one that gives a code or name gives the current one of the item its
       * id names, and one of an item whose kind gives its name forms gives
       * one of them, any other none. One that gives no code or name is as a
       * text keeps it, by id and form alone, which may name an item since
       * removed, or one of a scope that takes no part in the project since.
       */
      mentionProblems(text: string): string[] {
        return mentionsIn(text).flatMap(({ writtenAs, itemId, form }) => {
          const meant = self.namedItem(itemId);
          const markup = mentionMarkup(writtenAs, itemId, form);
          if (meant?.takesPart !== true) return writtenAs === "" ? [] : [`${markup}: ${itemId} names ${meant == null ? "no item" : "an item of an archived module"}.`];
          const formProblem = mentionFormProblem(meant, form);
          if (formProblem != null) return [`${markup}: ${formProblem}`];
          return writtenAs === "" || isMentionNameOf(meant, writtenAs, form) ? [] : [`${markup}: give ${meant.name} or ${mentionedName(meant, form)}, not ${writtenAs}.`];
        });
      },
      /** Why the answers cannot be given now, or null. */
      answerProblem(answers: readonly ThreadAnswer[]): string | null {
        for (const { threadId, text } of answers) {
          const thread = self.threads.find(({ id }) => id === threadId);
          if (thread == null) return `There is no thread ${threadId}. Read the open threads with get_workflow_state.`;
          if (thread.resolution != null) return `The spec owner resolved thread ${threadId}.`;
          const closed = self.threadClosed(threadId, thread.register, "thread replies");
          if (closed != null) return `Thread ${threadId}: ${closed}`;
          if (text.trim().length === 0) return `The reply to thread ${threadId} is empty.`;
        }
        return null;
      },
      /**
       * Each cycle the dependencies of items close, among the items `ids`
       * name and those they depend on, one line each, naming its items in
       * order: an item's state rests on what it depends on, so no item may
       * rest on itself through them. Dependencies may cross modules, so a
       * cycle is followed through every module of the project. Reads no
       * item's state, so it finds a cycle before anything reads one.
       */
      dependencyCycleProblems(ids: readonly string[]): UnitText[] {
        const known = new Map<string, readonly string[]>();
        const dependenciesOf = (id: string): readonly string[] => {
          const held = known.get(id);
          if (held != null) return held;
          const holder = self.holderOf(id);
          const found = holder == null ? [] : holder.scope.dependenciesOf(holder.located.item);
          known.set(id, found);
          return found;
        };
        return dependencyCycles(ids, dependenciesOf).map((cycle) => {
          const named = cycle.map((id) => self.namedLink(id));
          if (named.length === 1) return unitText`${named[0]!} depends on itself.`;
          const steps = named.map((name, at) => unitText`${name} depends on ${named[(at + 1) % named.length]!}`);
          return unitText`${joinedUnitText(steps.slice(0, -1), ", ")}, and ${steps.at(-1)!}: ${SELF_DEPENDENCY_LIMIT}.`;
        });
      },
    }))
    .views((self) => ({
      /** Why the changes cannot be made, one line per problem; empty when they can. Of a link to an item of a scope that takes no part in the project it says nothing, since a new one is refused with the item's links and one held before stays, but for those `comingBack` gives, checked as any other. */
      dependencyProblems(ids: readonly string[], comingBack: (id: string) => ReadonlySet<string> = () => new Set()): UnitText[] {
        const problems: UnitText[] = [];
        for (const id of ids) {
          const located = self.locate(id);
          if (located == null) continue;
          const name = self.namedLink(id);
          const checked = comingBack(id);
          const isArchived = (link: string) => self.isApart(link) && !checked.has(link);
          for (const dependency of located.item.dependencies) {
            // An item depending on itself is a cycle of one, named with the cycles below.
            if (dependency === id || isArchived(dependency)) continue;
            const holder = self.holderOf(dependency);
            if (holder == null) {
              problems.push(unitText`${name} depends on ${self.namedLink(dependency)}, which is not in its register.`);
              continue;
            }
            if (!self.mayDependOn(located.register, { register: holder.located.register, scope: holder.scope })) {
              problems.push(unitText`${name} depends on ${self.namedLink(dependency)}, which it may not: ${workflow.dependencyLimit(located.register)}.`);
            }
          }
          // A mention of an item that has since left its register stays, shown as a mention of a removed item; a new one is checked with the item's links.
          for (const mentioned of workflow.mentionedItems(located.item.kind, located.item.content)) {
            const holder = self.holderOf(mentioned);
            if (mentioned === id || holder == null || isArchived(mentioned)) continue;
            if (!self.mayDependOn(located.register, { register: holder.located.register, scope: holder.scope })) {
              problems.push(unitText`${name}'s text mentions ${self.namedLink(mentioned)}, which it may not depend on: ${workflow.dependencyLimit(located.register)}.`);
            }
          }
        }
        // Only dependencies can form a cycle; references always point to earlier stages.
        problems.push(...self.dependencyCycleProblems(ids.filter((id) => self.locate(id) != null)));
        return problems;
      },
      /**
       * The problems of items as written, by the rules of their kinds: a
       * value a field does not offer where it sits, and the kind's own check.
       * Checked once a whole set of changes is applied, so no order of the
       * changes matters.
       */
      /** The registers `changes` would close, open now and closed once they are made, as far as they go: tried on a copy, changing nothing. */
      registersClosedBy(changes: readonly ItemChange[]): string[] {
        return self.withTrialCopy((trial) => {
          trial.applyChanges(changes);
          return workflow.registerIds.filter((register) => !self.isClosed(register) && trial.isClosed(register));
        });
      },
      /** The problems of items as their kinds' rules find them; a choice an offer leaves out is no problem where it is of an item since gone that `heldBefore` gives, a link the item held before, or of a scope that takes no part in the project or an item of it, since a new one is refused with the item's content or links. */
      kindProblems(ids: readonly string[], heldBefore: (id: string) => ReadonlySet<string>): UnitText[] {
        return ids.flatMap((id) => {
          const located = self.locate(id);
          if (located == null) return [];
          const { item } = located;
          const definition = workflow.kind(item.kind);
          const name = self.namedLink(id);
          const problems: UnitText[] = [];
          for (const placed of placedFields(definition.fields, item.content)) {
            const { field } = placed;
            if (!("offered" in field) || field.offered == null) continue;
            const chosen = field.type === "items" ? chosenItems(placed.value) : textValue(placed.value) === "" ? [] : [textValue(placed.value)];
            if (chosen.length === 0) continue;
            const offer = field.offered({ content: item.content, path: placed.path, record: placed.record, module: self.reader });
            for (const value of chosen) {
              const linked = self.findLinked(value);
              if (offer.values.includes(value) || self.isApart(value) || (heldBefore(id).has(value) && linked == null)) continue;
              const shown = field.type === "items" ? self.namedLink(value) : field.type === "module" ? `"${self.moduleName(value)}"` : `"${value}"`;
              problems.push(unitText`${name}${placeLabel(placed.path)}: ${field.label} cannot be ${shown}: ${offer.rule}`);
            }
          }
          problems.push(...(definition.check?.(item.content, self.reader, id) ?? []).map((problem) => unitText`${name}: ${problem}`));
          return problems;
        });
      },
    }))
    .actions((self) => {
      /** Give an item the signature a signer gives it, as what `set` rests on when it is given in a set, at `at`, now unless told otherwise. It reads no unit's standing. */
      function signItem(item: Item, signer: Signer, set: SetBasis | null, at: string | null = new Date().toISOString()): void {
        const basis = self.currentBasisOf(item);
        item.signature = { ...signatureRecord(signer, self.revisionOf(item.id)!, set, at), version: self.versionOf(item.id)!, basis };
        item.basis = basis;
      }

      /** Give a coverage or an impact the signature a signer gives it, as `signItem` gives an item its own. */
      function signCoverageOrImpact(state: CoverageState | ImpactState, signer: Signer, set: SetBasis | null, at: string | null = new Date().toISOString()): void {
        const stage = self.stageNode(state.register)!;
        if (state.kind === "coverage") {
          stage.coverages.set(state.itemId, {
            ...signatureRecord(signer, state.covers, set, at),
            item: { id: state.itemId, version: self.versionOf(state.itemId)! },
            referencing: state.referencing.map((id) => ({ id, version: self.versionOf(id)! })),
          });
          return;
        }
        stage.impacts.set(state.itemId, { ...signatureRecord(signer, state.covers, set, at), before: state.before, after: state.after });
        // The stage takes the item in as it is now, or forgets it once it takes it in no more.
        if (takenIn(workflow.asStage(state.register)!).some(({ id }) => id === state.itemId)) stage.intake.set(state.itemId, state.after);
        else stage.intake.delete(state.itemId);
      }

      /** Give a unit the signature a signer gives it now. */
      function signUnit(unitId: string, signer: Signer, set: SetBasis | null): void {
        const state = self.unitState(unitId)!;
        if (state.kind === "item") signItem(self.locate(state.itemId)!.item, signer, set);
        else signCoverageOrImpact(state, signer, set);
      }

      function requireOpen(register: string, doing: string): void {
        const closed = self.stageClosed(register, doing);
        if (closed != null) throw new UserFacingError(closed);
      }

      /** What a stage takes in: the items in the stages it builds on, directly or through other stages, removed or not. */
      function takenIn(stage: StageDefinition): Item[] {
        return workflow.upstreamStages(stage).flatMap((upstream) => self.itemsOf(upstream));
      }

      /**
       * A write to a stage takes in each item it takes in that it has not
       * taken in yet; a write to a stage that held no item other than removed
       * items takes each in afresh, as it is now. A register of another
       * register kind takes in nothing.
       */
      function takeIn(register: string, afresh: boolean): void {
        const stage = workflow.asStage(register);
        const node = self.stageNode(register);
        if (stage == null || node == null) return;
        if (afresh) node.intake.clear();
        for (const item of takenIn(stage)) {
          if (!node.intake.has(item.id)) node.intake.set(item.id, self.versionOf(item.id)!);
        }
      }

      /** What `thread` is on, once the item of `ids` it is on, or whose coverage or impact it is on, goes; null when it is on none of them, or already keeps it. */
      function removedUnitOf(thread: Thread, ids: ReadonlySet<string>): RemovedUnit | null {
        if (thread.unitId == null || thread.removedUnit != null) return null;
        const { itemId } = parseUnitId(thread.unitId);
        const holder = ids.has(itemId) ? self.heldScopes.find(({ storedIndex }) => storedIndex.has(itemId)) : undefined;
        return holder == null ? null : { name: self.unitLabel(thread.unitId), text: holder.textOf(itemId) };
      }

      function markThreadsRemoved(ids: ReadonlySet<string>): void {
        const marked = self.threads.map((thread) => {
          const removedUnit = removedUnitOf(thread, ids);
          return removedUnit == null ? thread : { ...thread, removedUnit };
        });
        if (marked.some((thread, index) => thread !== self.threads[index])) self.threads = marked;
      }

      /** Delete each item of `ids` this scope stores, keeping its threads on them, their coverages and their impacts readable from their registers. */
      function deleteItems(ids: ReadonlySet<string>): void {
        const stored = new Set([...ids].filter((id) => self.storedIndex.has(id)));
        markThreadsRemoved(stored);
        // The index is built again once a register changes, so it is read before any does.
        const registers = new Set([...stored].map((id) => self.storedIndex.get(id)!.register));
        for (const id of stored) for (const register of workflow.registerIds) self.stageNode(register)?.coverages.delete(id);
        for (const register of registers) {
          const { items } = self.registerNode(register);
          const stays = items.map(({ id }) => !stored.has(id));
          // Items next to each other go at once, the last first, so that pages are sent what goes rather than the whole register.
          for (let end = stays.length; end > 0; ) {
            const start = stays.lastIndexOf(true, end - 1) + 1;
            if (start < end) items.splice(start, end - start);
            end = start - 1;
          }
        }
      }

      /** Delete each item of `ids` this scope stores, and forget what its stages took in of them. */
      function forget(ids: ReadonlySet<string>): void {
        deleteItems(ids);
        for (const id of ids) for (const register of workflow.registerIds) self.stageNode(register)?.intake.delete(id);
      }

      /** Let go, across the project, of each removed item that has left its register and that nothing names any more: done as each action that changes items ends. */
      /** Let go of each removed item nothing names, apart from those a thread's own work keeps and `kept`, such as what a write for a thread removed. */
      function letGo(kept: readonly string[] = []): void {
        letGoOfUnnamed(self.heldScopes, new Set([...(self.project?.threadRules?.keptItems() ?? []), ...kept]));
      }

      /** A record's problems against its fields: unknown fields, values of the wrong shape, required fields left empty, a choice outside its options, a module that takes no part in the project and that `before`, what the item named before, does not give, a marked mention giving another code. */
      function shapeProblems(fields: readonly FieldDefinition[], content: RecordContent, name: string | NamedUnit | UnitText, entry: string, before: ReadonlySet<string>): UnitText[] {
        const problems: UnitText[] = [];
        const known = new Set(fields.map((field) => field.name));
        for (const key of Object.keys(content)) {
          if (!known.has(key)) problems.push(unitText`${name}: ${entry} has no field ${key}; it has ${[...known].join(", ")}.`);
        }
        for (const field of fields) {
          const value = content[field.name] ?? null;
          const label = unitText`${name}: ${field.label}`;
          const isTexts = Array.isArray(value) && value.every((part) => typeof part === "string");
          switch (field.type) {
            case "items": {
              const chosenKind = workflow.kind(field.of);
              if (value != null && !isTexts) problems.push(unitText`${label} must be a list of ${chosenKind.plural.toLowerCase()}.`);
              else if (field.required && chosenItems(value).length === 0) problems.push(unitText`${name} is missing ${field.label}: choose ${field.single ? "one" : "at least one"} ${chosenKind.label.toLowerCase()}.`);
              else if (field.single && chosenItems(value).length > 1) problems.push(unitText`${label} chooses one ${chosenKind.label.toLowerCase()} only.`);
              break;
            }
            case "texts":
              if (value != null && !isTexts) problems.push(unitText`${label} must be a list of texts.`);
              else if (textsValue(value).some((part) => part.trim().length === 0)) problems.push(unitText`${label} has an empty entry.`);
              else if (field.required && textsValue(value).length === 0) problems.push(unitText`${name} is missing ${field.label}: give at least one.`);
              break;
            case "flag":
              if (value != null && typeof value !== "boolean") problems.push(unitText`${label} must be true or false.`);
              break;
            case "record": {
              const record = recordValue(value);
              if (value != null && (record == null || typeof value !== "object")) problems.push(unitText`${label} must be an object of its fields.`);
              else if (record == null || isEmptyValue(record)) {
                if (field.required) problems.push(unitText`${name} is missing ${field.label}.`);
              } else problems.push(...shapeProblems(field.fields, record, unitText`${name}, ${field.label.toLowerCase()}`, field.label.toLowerCase(), before));
              break;
            }
            case "one of": {
              const record = recordValue(value);
              const alternatives = field.alternatives.map(({ label: alternative }) => alternative.toLowerCase()).join(", ");
              if (value != null && record == null) problems.push(unitText`${label} must be an object holding one of ${alternatives}.`);
              else if (record == null || isEmptyValue(record)) {
                if (field.required) problems.push(unitText`${name} is missing ${field.label}: give one of ${alternatives}.`);
              } else {
                const nested = shapeProblems(field.alternatives, record, unitText`${name}, ${field.label.toLowerCase()}`, field.label.toLowerCase(), before);
                if (nested.length > 0) problems.push(...nested);
                else if (field.alternatives.filter((alternative) => !isEmptyValue(record[alternative.name])).length > 1) problems.push(unitText`${label} holds exactly one of ${alternatives}: keep the one meant.`);
              }
              break;
            }
            case "records": {
              const records = recordsValue(value);
              if (value != null && (!Array.isArray(value) || records.length !== value.length)) problems.push(unitText`${label} must be a list of objects, one per ${field.entry}.`);
              else if (field.required && records.length === 0) problems.push(unitText`${name} is missing ${field.label}: give at least one ${field.entry}.`);
              else records.forEach((record, index) => problems.push(...shapeProblems(field.fields, record, unitText`${name}, ${field.entry} ${index + 1}`, `a ${field.entry}`, before)));
              break;
            }
            case "module": {
              const modules = self.project?.scopes.filter(({ level }) => level === ScopeLevel.Module) ?? [];
              if (value != null && typeof value !== "string") problems.push(unitText`${label} must be the id of a module.`);
              else if (textValue(value).trim().length === 0) {
                if (field.required) problems.push(unitText`${name} is missing ${field.label}: give the id of a module.`);
              } else if (!modules.some(({ id }) => id === textValue(value).trim()) && !(before.has(textValue(value).trim()) && self.isApart(textValue(value).trim()))) {
                problems.push(unitText`${label} must be the id of a module of the product: ${modules.map(({ id, name: moduleName }) => `${id} (${moduleName})`).join(", ")}.`);
              }
              break;
            }
            case "text":
            case "choice":
              if (value != null && typeof value !== "string") problems.push(unitText`${label} must be text.`);
              else if (textValue(value).trim().length === 0) {
                if (field.required) problems.push(unitText`${name} is missing ${field.label}.`);
              } else if (field.type === "choice" && !field.options.includes(textValue(value).trim())) {
                problems.push(unitText`${label} must be one of ${field.options.join(", ")}.`);
              } else if (field.type === "text" && field.plain === true) {
                if (mentionsIn(textValue(value)).length > 0) problems.push(unitText`${label} is plain words: write it without a marked mention.`);
              } else if (field.type === "text") {
                problems.push(...self.mentionProblems(textValue(value)).map((problem) => unitText`${label}: ${problem}`));
              }
              break;
          }
        }
        return problems;
      }

      function contentProblems(kind: string, content: ItemContent, name: string | NamedUnit | UnitText, before: ReadonlySet<string>): UnitText[] {
        return shapeProblems(workflow.kind(kind).fields, content, name, `a ${workflow.kind(kind).label.toLowerCase()}`, before);
      }

      /** The content as stored: every field of its kind, at any depth. */
      function normalizedContent(kind: string, content: ItemContent): ItemContent {
        return normalizedRecord(workflow.kind(kind).fields, content);
      }

      /**
       * The problems of an item's links: the items its fields choose, its
       * references, those its text mentions and its dependencies. A link it
       * did not hold before must name an item that is not removed, of a scope
       * that takes part in the project; `before` lists those it held.
       */
      function linkProblems(
        register: string,
        kind: string,
        content: ItemContent,
        references: readonly string[],
        dependencies: readonly string[],
        before: ReadonlySet<string>,
        itemId: string | null,
        name: string | NamedUnit | UnitText,
      ): UnitText[] {
        const problems: UnitText[] = [];
        const definition = workflow.kind(kind);
        const stageKind = workflow.stageKind(kind);
        const placedChoices = placedFields(definition.fields, content).flatMap((placed) => (placed.field.type === "items" ? [{ ...placed, field: placed.field, chosen: chosenItems(placed.value) }] : []));
        const mentions = workflow.mentionedItems(kind, content);
        // A new link to an item of an archived module is refused once, for that alone, whichever way the item names it.
        const archived = new Set(
          [...placedChoices.flatMap(({ chosen }) => chosen), ...references, ...mentions, ...dependencies].filter((id) => !before.has(id) && self.findLinked(id)?.takesPart === false),
        );
        for (const id of archived) problems.push(unitText`${name}: ${self.namedLink(id)} is in an archived module, so it cannot be linked to.`);
        for (const placed of placedChoices) {
          const { field, chosen } = placed;
          const label = unitText`${name}${placeLabel(placed.path)}: ${field.label}`;
          if (new Set(chosen).size !== chosen.length) problems.push(unitText`${label} chooses an item twice.`);
          const choosable = new Set(self.choosableItems(register, field));
          const chosenKind = workflow.kind(field.of).label.toLowerCase();
          const ownRule = `a ${chosenKind} of its own scope that is not removed`;
          const rule = field.otherScopesToo === true ? `${ownRule}, or one of another scope that is not removed and that it may depend on: ${workflow.dependencyLimit(register)}` : ownRule;
          for (const reference of chosen) {
            if (choosable.has(reference) || archived.has(reference)) continue;
            // A choice the item held before stays while it is of the field's kind, or once its item is gone.
            const linked = self.findLinked(reference);
            if (before.has(reference) && (linked == null || linked.kind === field.of)) continue;
            problems.push(unitText`${label} names ${self.namedLink(reference)}, which it cannot choose: it chooses ${rule}.`);
          }
        }
        if (new Set(references).size !== references.length) problems.push(unitText`${name} references an item twice.`);
        const referenceRefusal = self.referenceRefusal(kind);
        for (const reference of references) {
          if (archived.has(reference)) continue;
          const refusal = referenceRefusal(reference, before.has(reference));
          if (refusal != null) problems.push(unitText`${name} lists ${self.namedLink(reference)} in its references; ${refusal}.`);
        }
        for (const mentioned of mentions) {
          if (before.has(mentioned) || archived.has(mentioned) || self.mayMentionInItemText(register, itemId, mentioned)) continue;
          problems.push(
            self.itemNameOf(mentioned) == null
              ? unitText`${name}'s text mentions ${self.namedLink(mentioned)}, which is not an item of this project.`
              : unitText`${name}'s text mentions ${self.namedLink(mentioned)}, which it may not: item text mentions only items of kinds whose definition lets it, other than the item itself, that the item may depend on.`,
          );
        }
        const dependencyRefusal = self.dependencyRefusal(kind, register, content, itemId);
        for (const dependency of dependencies) {
          if (archived.has(dependency)) continue;
          const refusal = dependencyRefusal(dependency);
          if (refusal != null) problems.push(unitText`${name} lists ${self.namedLink(dependency)} in its dependencies; ${refusal}.`);
        }
        const referencedKinds = new Set(
          self.referencesOfVersion(kind, { content, references }).flatMap((id) => {
            const located = self.locate(id);
            return located == null || located.item.removed ? [] : [located.item.kind];
          }),
        );
        const broken = (stageKind?.mustReference ?? []).filter(
          (rule) => referenceRuleApplies(rule, content) && !rule.kinds.some((candidate) => referencedKinds.has(candidate)),
        );
        // A broken rule is met by meeting one whose fewer kinds all lie within its own, so only that one is reported.
        const narrowest = broken.filter(
          (rule) => !broken.some((other) => other.kinds.length < rule.kinds.length && other.kinds.every((candidate) => rule.kinds.includes(candidate))),
        );
        for (const rule of narrowest) {
          const labels = rule.kinds.map((candidate) => workflow.kind(candidate).label.toLowerCase());
          const named = labels.length === 1 ? labels[0] : `${labels.slice(0, -1).join(", ")} or ${labels.at(-1)}`;
          const condition = referenceRuleCondition(rule, definition.fields);
          const because = condition == null ? "" : `, since its ${condition}`;
          problems.push(unitText`${name} references no ${named} of this module; reference at least one${because}.`);
        }
        return problems;
      }

      /** Apply one change to this module, returning its problems; nothing is changed when there are any. */
      /** `single` says this is the only change written, so a new item is named on its own rather than by its place in the list. */
      /** The name a write's problems give an item it adds. */
      function addedName(change: Extract<ItemChange, { type: "add" }>, label: string, single: boolean): string {
        const definition = workflow.kind(change.kind);
        return single ? `The new ${definition.label.toLowerCase()}` : `${label} (a new ${definition.label.toLowerCase()})`;
      }

      /**
       * Add the item an add change describes, holding its content and no
       * links yet, so that every change of the write can name it; its links
       * are set once every item the write adds exists. Gives the item, or why
       * it was not added.
       */
      function createAdded(change: Extract<ItemChange, { type: "add" }>, outcome: ChangeOutcome, label: string, single: boolean, closed: string | UnitText | null): Item | UnitText[] {
        if (!workflow.isRegister(change.register)) return [unitText`${label}: there is no register ${change.register}.`];
        const register = workflow.register(change.register);
        if (!register.kinds.some(({ kind }) => kind === change.kind)) {
          return [unitText`${label}: ${register.label} holds ${register.kinds.map(({ kind }) => kind).join(", ")}, not ${change.kind}.`];
        }
        const definition = workflow.kind(change.kind);
        const name = addedName(change, label, single);
        const shapeProblems = contentProblems(change.kind, change.content, name, new Set());
        if (shapeProblems.length > 0) return shapeProblems;
        const problems: UnitText[] = [];
        if (definition.single && self.activeItems(change.register).some(({ kind }) => kind === change.kind)) {
          problems.push(unitText`${name}: ${register.label} already has its ${definition.label.toLowerCase()}; change it instead.`);
        }
        if (closed != null) problems.push(unitText`${name}: ${closed}`);
        if (self.findLinked(change.id) != null) problems.push(unitText`${name}: another item already has the id ${change.id}.`);
        if (problems.length > 0) return problems;
        const item = ItemModel.create({ id: change.id, kind: change.kind, content: normalizedContent(change.kind, change.content), references: [], dependencies: [] });
        const afresh = self.activeItems(change.register).length === 0;
        self.registerNode(change.register).items.push(item);
        takeIn(change.register, afresh);
        outcome.added.push(item.id);
        return item;
      }

      /** Set the links of the item an add change added, `item`, or give why they cannot be set. */
      function linkAdded(change: Extract<ItemChange, { type: "add" }>, item: Item, label: string, single: boolean): UnitText[] {
        const problems = linkProblems(change.register, change.kind, item.content, change.references, change.dependencies, new Set(), item.id, addedName(change, label, single));
        if (problems.length > 0) return problems;
        setLinks(item, change.references, change.dependencies);
        return [];
      }

      function applyChange(change: Exclude<ItemChange, { type: "add" }>, outcome: ChangeOutcome, label: string, single: boolean, heldBefore: (id: string) => ReadonlySet<string>, closed: string | UnitText | null): UnitText[] {
        const located = self.locate(change.item);
        if (located == null) return [unitText`${label}: there is no item ${change.item}.`];
        const { item, register } = located;
        const name = self.namedLink(item.id);
        if (closed != null) return [unitText`${name}: ${closed}`];
        if (item.removed) return [unitText`${name} is removed.`];
        if (change.type === "remove") {
          item.removed = true;
          takeIn(register, false);
          outcome.removed.push(item.id);
          return [];
        }
        const merged = { ...item.content, ...(change.content ?? {}) } as ItemContent;
        const shapeProblems = contentProblems(item.kind, merged, name, heldBefore(item.id));
        if (shapeProblems.length > 0) return shapeProblems;
        const content = normalizedContent(item.kind, merged);
        const references = change.references ?? [...item.references];
        const dependencies = change.dependencies ?? [...item.dependencies];
        const problems = linkProblems(register, item.kind, content, references, dependencies, heldBefore(item.id), item.id, name);
        if (problems.length > 0) return problems;
        if (revisionOf({ ...self.versionOf(item.id)!, content, references, dependencies }) === self.revisionOf(item.id)) {
          outcome.unchanged.push(item.id);
          return [];
        }
        item.content = content;
        setLinks(item, references, dependencies);
        takeIn(register, false);
        outcome.changed.push(item.id);
        return [];
      }

      /**
       * Apply a write's changes: first add every item it adds, holding its
       * content, then apply each change in order, an added item's links
       * among them, so any change may name an item the write adds; then
       * rest every item the write added or changed on what it links to as
       * the write leaves it. A write for a thread, `forThread`, is closed as
       * the thread's own work is.
       */
      function applyAll(changes: readonly ItemChange[], forThread: string | null): { outcome: ChangeOutcome; problems: UnitText[] } {
        const outcome: ChangeOutcome = { added: [], changed: [], removed: [], unchanged: [] };
        // The links each changed item held before the write, which its change and its kind's offers let it keep, and the versions it rested on; an item the write adds held none.
        const before = new Map(
          changes.flatMap((change) => {
            const located = change.type === "change" ? self.locate(change.item) : null;
            return located == null ? [] : [[located.item.id, { links: self.heldLinks(located.item), restedOn: self.versionsRestedOn(located.item) }] as const];
          }),
        );
        const heldBefore = (id: string): ReadonlySet<string> => before.get(id)?.links ?? new Set();
        // Whether a register is closed to each change is decided on the project as it is before the write, never part way through it, so a write and its trial decide alike.
        const closed = changes.map((change) => {
          const located = change.type === "add" ? null : self.locate(change.item);
          const why =
            change.type === "add"
              ? workflow.isRegister(change.register)
                ? self.writeClosed(change.register, null, forThread)
                : null
              : located == null
                ? null
                : self.writeClosed(located.register, located.item.id, forThread);
          return why;
        });
        const single = changes.length === 1;
        // Every item the write adds exists before any links are set, so that the write's changes can name each other; each add links only the item it added itself.
        const added: { change: Extract<ItemChange, { type: "add" }>; item: Item; label: string }[] = [];
        const problems = changes.flatMap((change, index) => {
          if (change.type !== "add") return [];
          const label = `Change ${index + 1}`;
          const created = createAdded(change, outcome, label, single, closed[index] ?? null);
          if (Array.isArray(created)) return created;
          added.push({ change, item: created, label });
          return [];
        });
        problems.push(...added.flatMap(({ change, item, label }) => linkAdded(change, item, label, single)));
        problems.push(...changes.flatMap((change, index) => (change.type === "add" ? [] : applyChange(change, outcome, `Change ${index + 1}`, single, heldBefore, closed[index] ?? null))));
        for (const id of [...outcome.added, ...outcome.changed]) {
          const item = self.locate(id)!.item;
          item.basis = self.currentBasisOf(item, before.get(id)?.restedOn);
        }
        problems.push(...self.dependencyProblems([...outcome.added, ...outcome.changed]));
        if (problems.length === 0) problems.push(...self.kindProblems([...outcome.added, ...outcome.changed], heldBefore));
        return { outcome, problems };
      }

      function addMessage(threadId: string, message: Thread["messages"][number]): void {
        self.threads = self.threads.map((thread) =>
          thread.id === threadId ? { ...thread, messages: [...thread.messages, message] } : thread,
        );
      }

      /** Refuses a message, naming each one, when a marked mention is wrong, as `mentionProblems` finds it, or is of an item of a scope that takes no part in the project: a message never written before mentions none. */
      function checkMentions(text: string): void {
        const apart = mentionsIn(text).filter(({ writtenAs, itemId }) => writtenAs === "" && self.findLinked(itemId)?.takesPart === false);
        const problems = [...self.mentionProblems(text), ...apart.map(({ itemId }) => `${self.itemNameOf(itemId) ?? itemId} is in an archived module, so a new message cannot mention it.`)];
        if (problems.length > 0) throw new UserFacingError(problems.join("\n"));
      }

      /** A message's text as it is kept, once its marked mentions pass. */
      function keptMessage(text: string): string {
        checkMentions(text);
        return keptMessageText(text);
      }

      /** Posts each answer, its marked mentions already checked, with the annotations its writer gives, kept and never read here. */
      function postAnswers(answers: readonly ThreadAnswer[], author: ThreadAuthor, withChanges: boolean) {
        for (const { threadId, text, annotations } of answers) {
          addMessage(threadId, {
            id: newId(),
            author,
            text: keptMessageText(text),
            at: new Date().toISOString(),
            ...(withChanges ? { withChanges: true as const } : {}),
            ...(annotations == null ? {} : { annotations }),
          });
        }
      }

      function openThread(threadId: string): Thread {
        const thread = self.threads.find(({ id }) => id === threadId);
        if (thread == null) throw new UserFacingError(`There is no thread ${threadId}.`);
        if (thread.resolution != null) throw new UserFacingError(`Thread ${threadId} is resolved.`);
        return thread;
      }

      /** Refuse the own work of a thread, `threadId`, or of a thread not yet opened for null, while its register is closed to it, as `threadClosed` says. */
      function requireOpenToThread(threadId: string | null, register: string, doing: string): void {
        const closed = self.threadClosed(threadId, register, doing);
        if (closed != null) throw new UserFacingError(closed);
      }

      /** Opens a thread on a register itself with a first message from `author`, with the annotations another module gives it; refused for no register, a register closed to a new thread or an empty message. */
      function openThreadOn(register: string, text: string, author: ThreadAuthor, annotations?: ThreadMessage["annotations"]): string {
        if (!workflow.isRegister(register)) throw new UserFacingError(`There is no register ${register}.`);
        requireOpenToThread(null, register, "new threads");
        if (text.trim().length === 0) throw new UserFacingError("Write a message.");
        const message: ThreadMessage = { id: newId(), author, text: keptMessage(text), at: new Date().toISOString(), ...(annotations == null ? {} : { annotations }) };
        const thread: Thread = { id: newId(), unitId: null, register, removedUnit: null, messages: [message], resolution: null };
        self.threads = [...self.threads, thread];
        return thread.id;
      }

      /**
       * Move items, all or none, to a register of another module or of the
       * product level that holds their kinds, as a module's definition asks:
       * they leave this scope as `leaving` says and arrive as `putIn`
       * says, tried on a copy of the scope they go to; refused when an item
       * that depends on a moved item, wherever it is, could no longer
       * depend on it where it goes. Every refusal is found before anything
       * changes. A moved item is in another scope, which is a change of it:
       * its signature stops counting, and every item resting on it is out of
       * date.
       */
      function moveItems(ids: string[], to: MoveTarget): void {
        const scopes = self.project?.scopes ?? [];
        const from = scopes.find(({ scope }) => Object.is(scope, self));
        if (from == null) throw new UserFacingError("Items move between the product level and the modules of a project that has modules.");
        const target = scopes.find(({ id }) => id === to.scope);
        if (target === from) throw new UserFacingError("The items are there already.");
        if (target == null) throw new UserFacingError("That module could not be read.");
        target.scope.withTrialCopy((trial) => trial.putIn(to.register, from.scope.leaving(ids)));
        const problems = scopes.flatMap((holder) =>
          holder.scope
            .dependentsRefusing(ids, { register: to.register, scope: target.scope })
            .map(({ dependent, on }) => `${holder.level === ScopeLevel.Product ? "The product level's" : `${holder.name}'s`} ${holder.scope.shownNameOf(dependent) ?? holder.scope.codeOf(dependent)} depends on ${target.scope.shownNameOf(on) ?? on}, which it could no longer depend on there.`),
        );
        if (problems.length > 0) throw new UserFacingError(problems.join("\n"));
        target.scope.putIn(to.register, from.scope.takeOut(ids));
        letGo();
      }

      return {
        moveItems,
        /**
         * Take items out of this module for another, all or none, as
         * `leaving` gives them, and return them. Each stage that took one in
         * asks for an impact on it, as on any change.
         */
        takeOut(ids: string[]): MovedItem[] {
          const moved = self.leaving(ids);
          const moving = new Set(ids);
          self.threads = self.threads.filter(({ unitId }) => unitId == null || !moving.has(unitId));
          deleteItems(moving);
          return moved;
        },
        /**
         * Put items another module, or the product level, took out into a
         * register of this one that is not closed, keeping their ids, their
         * signatures and their threads. Throws every problem the items have
         * here, by the same rules as a write.
         */
        putIn(register: string, moved: readonly MovedItem[]) {
          if (!workflow.isRegister(register)) throw new UserFacingError(`There is no register ${register}.`);
          requireOpen(register, "moving items in");
          const definition = workflow.register(register);
          const misplaced = moved.filter(({ kind }) => !definition.kinds.some((held) => held.kind === kind));
          if (misplaced.length > 0) throw new UserFacingError(`${definition.label} holds no ${misplaced.map(({ kind }) => kind).join(", ")}.`);
          const taken = moved.filter(({ id }) => self.storedIndex.has(id));
          if (taken.length > 0) throw new UserFacingError(`Items ${taken.map(({ id }) => id).join(", ")} are here already.`);
          const afresh = self.activeItems(register).length === 0;
          const node = self.registerNode(register);
          for (const { id, kind, content, dependencies, signature } of moved) {
            node.items.push(ItemModel.create({ id, kind, content, references: [], dependencies: [...dependencies], signature }));
          }
          self.threads = [...self.threads, ...moved.flatMap(({ threads }) => threads.map((thread) => ({ ...thread, register })))];
          takeIn(register, afresh);
          const ids = moved.map(({ id }) => id);
          for (const id of ids) {
            const { item } = self.locate(id)!;
            item.basis = self.currentBasisOf(item);
          }
          const problems = moved.flatMap(({ id, kind, content, dependencies }) => linkProblems(register, kind, content, [], dependencies, new Set(), id, self.namedLink(id)));
          const heldNone = () => new Set<string>();
          problems.push(...self.dependencyProblems(ids));
          if (problems.length === 0) problems.push(...self.kindProblems(ids, heldNone));
          if (problems.length > 0) throw new UserFacingError(joinedUnitText(problems, "\n"));
        },
        /**
         * Write, change and remove items, all or none. Items are named by
         * id; an item written gets the current versions of what it links to
         * as its basis, and an item written exactly as it was is left as it
         * was. Throws every problem at once. The threads it answers are
         * checked against the module as the write leaves it. A write for a
         * thread, `forThread`, is closed as that thread's own work is; any
         * other as `writeClosed` says of each item.
         */
        writeItems(changes: ItemChange[], replies: { answers: readonly ThreadAnswer[]; author: ThreadAuthor } | null = null, forThread: string | null = null): ChangeOutcome {
          const answering = replies?.answers ?? [];
          const answerProblem = self.answerProblem(answering);
          if (answerProblem != null) throw new UserFacingError(answerProblem);
          // The answers' marked mentions name items as they are before the write, or, by id alone, items it adds.
          for (const { text } of answering) checkMentions(text);
          // A write never builds on what it changes itself: a stage and a stage building on it change in separate writes.
          const touched = [
            ...new Set(changes.flatMap((change) => {
              const register = change.type === "add" ? change.register : self.locate(change.item)?.register;
              return register != null && workflow.isRegister(register) ? [register] : [];
            })),
          ];
          for (const later of touched) {
            const earlier = touched.find((register) => workflow.buildsOn(later, register));
            if (earlier == null) continue;
            const [earlierLabel, laterLabel] = [workflow.register(earlier).label, workflow.register(later).label];
            const once = forThread == null ? `${earlierLabel} is complete again` : `what the thread holds in ${earlierLabel} is signed`;
            throw new UserFacingError(`This write changes ${earlierLabel} and ${laterLabel}, which builds on it. Change ${earlierLabel} first; change ${laterLabel} once ${once}.`);
          }
          // What the write removes as a thread's own work, for that thread or of what a thread holds, stays kept for that work to bring back.
          const rules = self.project?.threadRules ?? null;
          const ownWork = (id: string) => forThread != null || rules?.holdingThread(id) != null;
          const keptRemovals = changes.flatMap((change) => (change.type === "remove" && ownWork(change.item) ? [change.item] : []));
          // The write is made on this scope itself and taken back whole when it meets a problem, so a copy of the scope is never built to try it first.
          const outcome = takenBackOnFailure(self, [self], () => {
            const applied = applyAll(changes, forThread);
            if (applied.problems.length > 0) throw new UserFacingError(joinedUnitText(applied.problems, "\n"));
            // Each answer passed above, so one that fails now is in a stage this write closes.
            const closed = answering.find((answer) => self.answerProblem([answer]) != null);
            if (closed != null) {
              const label = workflow.register(self.threads.find(({ id }) => id === closed.threadId)!.register).label;
              throw new UserFacingError(
                `This write closes ${label}, where thread ${closed.threadId} is. Write without answering it, and answer it once ${label} is open again.`,
              );
            }
            return applied.outcome;
          });
          if (replies != null) postAnswers(replies.answers, replies.author, changes.length > 0);
          letGo(keptRemovals);
          return outcome;
        },
        /** Apply changes as far as they go, returning their problems: on a trial copy, as a check tries them before a change is made, for a thread, `forThread`, or for none. */
        applyChanges(changes: readonly ItemChange[], forThread: string | null = null) {
          return applyAll(changes, forThread);
        },
        /**
         * Put a register's items in the given order, all or none. The order names
         * every item of the register once, by id, and changes no item's content.
         * Only codes, which are positions, move. A reorder for a thread,
         * `forThread`, is closed as that thread's own work is.
         */
        reorderItems(register: string, itemIds: readonly string[], forThread: string | null = null): ReorderOutcome {
          if (!workflow.isRegister(register)) throw new UserFacingError(`There is no register ${register}.`);
          const definition = workflow.register(register);
          const closed = forThread == null ? self.stageClosed(register, "reordering") : self.writeClosed(register, null, forThread);
          if (closed != null) throw new UserFacingError(closed);
          const items = self.itemsOf(register);
          const byId = new Map(items.map((item) => [item.id, item]));
          const seen = new Set<string>();
          const ordered: Item[] = [];
          const problems: string[] = [];
          for (const id of itemIds) {
            const item = byId.get(id);
            if (item == null) {
              problems.push(`${self.codeOf(id) ?? id} is not an item of ${definition.label}.`);
              continue;
            }
            if (seen.has(id)) {
              problems.push(`${self.codeOf(id)} appears more than once in the order.`);
              continue;
            }
            seen.add(id);
            ordered.push(item);
          }
          const missing = items.filter((item) => !seen.has(item.id));
          if (missing.length > 0) {
            problems.push(
              `Name every item of ${definition.label} once; the order leaves out ${missing.map((item) => self.codeOf(item.id)).join(", ")}.`,
            );
          }
          if (problems.length > 0) throw new UserFacingError(problems.join("\n"));
          const before = new Map(items.map((item) => [item.id, self.codeOf(item.id)!]));
          if (items.every((item, index) => item.id === ordered[index]!.id)) return { reordered: false, recoded: [] };
          // The removed items it keeps after they left it come after its items.
          const node = self.registerNode(register);
          node.items.replace([...ordered, ...node.items.filter(({ id }) => self.locate(id) == null)]);
          return {
            reordered: true,
            recoded: ordered
              .map((item) => ({ id: item.id, before: before.get(item.id)!, after: self.codeOf(item.id)! }))
              .filter(({ before: was, after }) => was !== after),
          };
        },
        /**
         * Sign a unit as the signer was shown it, `shown` being what a
         * signature covered then, as only an explicit act of signing does.
         * Signing what is already signed as shown, such as twice in a row,
         * changes nothing.
         */
        sign(unitId: string, shown: string, signer: Signer = SPEC_OWNER) {
          const closed = self.signingClosed(unitId);
          if (closed != null) throw new UserFacingError(closed);
          if (self.signingCovers(unitId) !== shown) {
            throw new UserFacingError(unitText`${self.namedUnit(unitId)} changed since it was shown, so it was not signed. Read it again, then sign.`);
          }
          if (!self.signable(unitId)) return;
          signUnit(unitId, signer, null);
          letGo();
        },
        /**
         * Count every unit of this scope as signed, by the spec owner at no
         * known time, as an import of a spec with no signatures reads it.
         * Such a spec was agreed before it was exported, so no unit waits for
         * its stage to open, as one signed now does: an open thread, or a link
         * to a removed item, keeps a unit from being approved, not from being
         * signed.
         */
        signImported(): void {
          for (const register of workflow.registerIds) {
            for (const item of self.itemsOf(register)) signItem(item, SPEC_OWNER, null, null);
            for (const state of [...self.coverageStates(register), ...self.impactStates(register)]) signCoverageOrImpact(state, SPEC_OWNER, null, null);
          }
          letGo();
        },
        signInSet(unitId: string, signer: Signer, basis: SetBasis): void {
          signUnit(unitId, signer, basis);
        },
        /**
         * Sign in one act each of `units`, in whichever scopes of the project
         * hold them, that can be signed in a set and is still as the agent
         * that proposed it reviewed it, recording what each rests on; every
         * other unit stays unsigned. A unit that can be signed only once
         * others of `units` it rests on are is signed after them, and units
         * resting on each other in a cycle are signed together, so a chain
         * or a cycle is signed in the one act; units resting on none of the
         * others keep their order.
         */
        signSet(units: readonly SetUnit[], signer: Signer = SPEC_OWNER): SetOutcome {
          const outcome: SetOutcome = { signed: [], unsigned: [] };
          const held = units.map((unit) => {
            const { itemId } = parseUnitId(unit.unitId);
            return { ...unit, holder: self.heldScopes.find(({ storedIndex }) => storedIndex.has(itemId)) ?? null };
          });
          const asReviewed = held.flatMap(({ holder, ...unit }) => (holder != null && holder.signingCovers(unit.unitId) === unit.covers ? [{ ...unit, holder }] : []));
          const groups = oneActGroups(
            asReviewed,
            ({ unitId, holder }, signedFirst) => holder.signableInSet(unitId, signedFirst),
            ({ unitId, holder }) => unitRestsOn(holder, unitId),
          );
          for (const group of groups) {
            // A unit is signed once those of the set it rests on are, or with the others of its cycle.
            const together = new Set(group.map(({ unitId }) => unitId));
            for (const { unitId, basis, holder } of group) {
              if (!holder.signableInSet(unitId, together)) continue;
              holder.signInSet(unitId, signer, basis);
              outcome.signed.push(unitId);
            }
          }
          const signed = new Set(outcome.signed);
          for (const { unitId, covers, holder } of held) {
            if (signed.has(unitId)) continue;
            if (holder?.signable(unitId) !== true) outcome.unsigned.push({ unitId, reason: "not-signable" });
            else if (!holder.signableInSet(unitId)) outcome.unsigned.push({ unitId, reason: "not-in-set" });
            else if (holder.signingCovers(unitId) !== covers) outcome.unsigned.push({ unitId, reason: "changed" });
            else outcome.unsigned.push({ unitId, reason: "not-signable" });
          }
          letGo();
          return outcome;
        },
        /**
         * Return an item changed since its last signature to the version that
         * signature covers: its content, links and removal. One signed in
         * another scope moves back first, to the register of that scope that
         * holds its kind, as any move does.
         */
        restoreSigned(itemId: string) {
          const state = self.itemState(itemId);
          if (state == null || state.signature == null) throw new UserFacingError("There is no signed version to return to.");
          const closed = self.writeClosed(state.register, itemId, null);
          if (closed != null) throw new UserFacingError(closed);
          const signed = state.signature.version;
          // Returning an item already as signed, such as twice in a row, changes nothing.
          if (revisionOf(signed) === state.revision) return;
          if (signed.scope !== state.version.scope) {
            const target = self.project?.scopes.find(({ id }) => id === signed.scope);
            if (target == null) throw new UserFacingError("The scope its signed version is in is no longer part of the project.");
            moveItems([itemId], { scope: target.id, register: target.scope.workflow.registerOfKind(state.itemKind) });
            target.scope.restoreSigned(itemId);
            return;
          }
          const item = self.locate(itemId)!.item;
          item.removed = signed.removed;
          item.content = signed.content;
          setLinks(item, signed.references, signed.dependencies);
          // Refused before anything reads the state of an item resting on itself; the action is taken back whole.
          const cycles = self.dependencyCycleProblems([itemId]);
          if (cycles.length > 0) throw new UserFacingError(joinedUnitText(cycles, "\n"));
          letGo();
        },
        markThreadsRemoved,
        forget,
        /** The spec owner writes a message on a unit: a new thread, or the next message of its open one. Returns the thread's id. */
        messageUnit(unitId: string, text: string): string {
          const state = self.unitState(unitId);
          if (state == null) throw new UserFacingError("That no longer exists.");
          const open = self.openThreadOf(unitId);
          requireOpenToThread(open?.id ?? null, state.register, open == null ? "new threads" : "new messages");
          if (text.trim().length === 0) throw new UserFacingError("Write a message.");
          const message = { id: newId(), author: SPEC_OWNER, text: keptMessage(text), at: new Date().toISOString() };
          if (open != null) {
            addMessage(open.id, message);
            return open.id;
          }
          const thread: Thread = { id: newId(), unitId, register: state.register, removedUnit: null, messages: [message], resolution: null };
          self.threads = [...self.threads, thread];
          return thread.id;
        },
        /**
         * The spec owner opens a thread on a register itself: always a new
         * thread of its own, its message with the annotations another module
         * gives it. Returns the thread's id.
         */
        openRegisterThread(register: string, text: string, annotations?: ThreadMessage["annotations"]): string {
          return openThreadOn(register, text, SPEC_OWNER, annotations);
        },
        /** An agent opens a thread on a register with its own message, as another module lets it; the spec owner opens one with `openRegisterThread`. */
        openRegisterThreadAsAgent(register: string, text: string, agentId: string): string {
          return openThreadOn(register, text, { kind: "agent", agentId });
        },
        /** The spec owner replies in an open thread, including one whose unit is gone, with the annotations another module gives the reply. */
        replyAsSpecOwner(threadId: string, text: string, annotations?: ThreadMessage["annotations"]) {
          const thread = openThread(threadId);
          requireOpenToThread(threadId, thread.register, "thread replies");
          if (text.trim().length === 0) throw new UserFacingError("Write a reply.");
          addMessage(threadId, { id: newId(), author: SPEC_OWNER, text: keptMessage(text), at: new Date().toISOString(), ...(annotations == null ? {} : { annotations }) });
        },
        /** The spec owner resolves a thread; only the spec owner does. */
        resolveThread(threadId: string) {
          const thread = openThread(threadId);
          requireOpenToThread(threadId, thread.register, "resolving threads");
          self.threads = self.threads.map((candidate) =>
            candidate.id === threadId ? { ...candidate, resolution: { at: new Date().toISOString() } } : candidate,
          );
        },
        /** Keep another module's annotation with a thread, under the module's own key; null takes it away. */
        annotateThread(threadId: string, key: string, value: unknown) {
          if (!self.threads.some(({ id }) => id === threadId)) throw new UserFacingError(`There is no thread ${threadId}.`);
          self.threads = self.threads.map((thread) => {
            if (thread.id !== threadId) return thread;
            const { [key]: _replaced, ...others } = thread.annotations ?? {};
            const annotations = value == null ? others : { ...others, [key]: value };
            const { annotations: _kept, ...rest } = thread;
            return Object.keys(annotations).length === 0 ? rest : { ...rest, annotations };
          });
        },
        /**
         * Return items to versions kept elsewhere, such as the changes a
         * thread set aside, in whichever scopes of the project they are
         * given with, with no stage rule, as moving in the history does.
         * Every item is set in every scope before any is rested on what it
         * links to, so each is written against the current versions of its
         * links, whichever scope holds them and in whatever order they
         * come; a link to an item of a scope that takes no part in the
         * project keeps the version it rested on before, or, coming back
         * with the item, rests on the current one. Throws, naming
         * each cycle, when a returned item would close a dependency cycle,
         * having set what it set: the caller takes it back.
         */
        returnItems(returns: readonly ScopedReturn[]) {
          const byScope = new Map<Scope, ItemReturn[]>();
          for (const { scope, entry } of returns) byScope.set(scope, [...(byScope.get(scope) ?? []), entry]);
          // Read before anything is set, in the scope storing each item, which may be another than the one it returns to.
          const restedOn = new Map<string, Basis>(returns.map(({ entry }) => [entry.id, {}]));
          for (const { scope, entry } of returns) {
            const stored = scope.storedIndex.get(entry.id);
            if (stored != null) restedOn.set(entry.id, scope.versionsRestedOn(stored.item));
          }
          for (const [scope, entries] of byScope) scope.setReturned(entries);
          for (const scope of byScope.keys()) scope.restReturned(restedOn);
          // Refused before anything reads the state of an item resting on itself; the caller takes back what was set.
          const cycles = self.dependencyCycleProblems([...restedOn.keys()]);
          if (cycles.length > 0) throw new UserFacingError(joinedUnitText(cycles, "\n"));
        },
        /**
         * Set items of this scope to versions kept elsewhere, as the first
         * step of `returnItems`: each to its version, an item it no longer
         * stores made again under its id, and an item with no version taken
         * out and forgotten by the stages that took it in. An item's
         * signature stays as it is. It touches this scope alone, so a trial
         * copy can try it: a removed item it leaves unnamed is let go of by
         * the next change that lets go.
         */
        setReturned(returns: readonly ItemReturn[]) {
          for (const entry of returns) {
            const { id, kind, register, version } = entry;
            if (version == null) {
              forget(new Set([id]));
              continue;
            }
            const stored = self.storedIndex.get(id);
            if (stored == null) {
              const afresh = self.activeItems(register).length === 0;
              const item = ItemModel.create({ id, kind, content: version.content, references: [...version.references], dependencies: [...version.dependencies], removed: version.removed, ...(entry.history == null ? {} : { addedAt: entry.history.addedAt, history: entry.history.versions }) });
              self.registerNode(register).items.push(item);
              takeIn(register, afresh);
              continue;
            }
            const { item } = stored;
            item.content = version.content;
            setLinks(item, version.references, version.dependencies);
            item.removed = version.removed;
          }
        },
        /** Rest the items of `restedOn` this scope stores on what they link to now, as the last step of `returnItems`; each comes with the versions it rested on before it was set. */
        restReturned(restedOn: ReadonlyMap<string, Basis>) {
          for (const [id, before] of restedOn) {
            const stored = self.storedIndex.get(id);
            if (stored == null) continue;
            const now = Object.fromEntries(
              [...self.heldLinks(stored.item)].flatMap((link) => {
                const version = self.findLinked(link)?.version;
                return version == null ? [] : [[link, version] as const];
              }),
            );
            stored.item.basis = self.currentBasisOf(stored.item, { ...now, ...before });
          }
        },
        /**
         * The problems of items as they stand, by the rules a write checks
         * apart from the stage rule: their content, links, dependencies and
         * kinds' rules; empty when they have none. What an item names of a
         * scope that takes no part in the project stays, as a write lets it,
         * when `heldBefore` gives it, named before the items came to stand so,
         * or `comingBack`, named by the version kept elsewhere that came back;
         * a link that comes back so is still one its module must let it have.
         */
        itemProblems(ids: readonly string[], heldBefore: (id: string) => ReadonlySet<string>, comingBack: (id: string) => ReadonlySet<string>): UnitText[] {
          const kept = (id: string) => new Set([...heldBefore(id), ...comingBack(id)].filter(self.isApart));
          const newlyBack = (id: string) => new Set([...comingBack(id)].filter((link) => !heldBefore(id).has(link)));
          const problems = ids.flatMap((id) => {
            const located = self.locate(id);
            if (located == null || located.item.removed) return [];
            const { item, register } = located;
            const name = self.namedLink(id);
            const shape = contentProblems(item.kind, item.content, name, kept(id));
            return shape.length > 0 ? shape : linkProblems(register, item.kind, item.content, item.references, item.dependencies, kept(id), id, name);
          });
          problems.push(...self.dependencyProblems(ids, newlyBack));
          if (problems.length === 0) problems.push(...self.kindProblems(ids, kept));
          return problems;
        },
        /**
         * Another than the spec owner replies, each answer with the annotations
         * it gives: with no changes, or, `withChanges`, with a write of another
         * scope's items for these threads; a reply with this scope's changes is
         * part of writeItems.
         */
        answerThreads(answers: ThreadAnswer[], author: ThreadAuthor, withChanges = false) {
          const problem = self.answerProblem(answers);
          if (problem != null) throw new UserFacingError(problem);
          for (const { text } of answers) checkMentions(text);
          postAnswers(answers, author, withChanges);
        },
      };
    })
    .actions((self) => ({
      /** Record that each of `registers` became complete now, as `recordCompletions` finds them. */
      recordCompletions(registers: readonly string[]) {
        const at = new Date().toISOString();
        for (const register of registers) self.registerNode(register).completedAt = at;
      },
    }));
  return model;
}

export type WorkflowModuleModel = ReturnType<typeof workflowModuleModel>;
export type WorkflowModule = Instance<WorkflowModuleModel>;
