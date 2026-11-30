import { comparer } from "mobx";
import { addMiddleware, cast, getSnapshot, getType, type Instance, types } from "mobx-state-tree";

import { UserFacingError } from "lib/errors";
import { uuid } from "utilities";

import { cachedView, keyedView } from "./cachedViews";
import { type FieldDefinition, itemsFields, type ModuleReader, placedFields, type ReadItem, referenceRuleApplies, referenceRuleCondition, type ShownParts, type Workflow } from "./definition";
import { codesMatch } from "./fragmentCodes";
import { fingerprint } from "./hash";
import {
  chosenItems,
  type CoverageSignature,
  type FieldValue,
  type ImpactSignature,
  type ItemContent,
  type ItemSignature,
  type ItemVersion,
  type RecordContent,
  recordsValue,
  recordValue,
  type Removal,
  removalRevision,
  removedRevision,
  revisionOf,
  type SetBasis,
  type SignatureRecord,
  type Signer,
  SPEC_OWNER,
  textsValue,
  textValue,
} from "./records";
import {
  type Thread,
  type ThreadAnswer,
  type ThreadAuthor,
  addedMentionsIn,
  keptMentions,
  keptMessageText,
  mentionMarkup,
  mentionsIn,
  replaceAddedMentions,
  replaceMentions,
  type ThreadMessage,
} from "./threads";
import {
  coverageUnitId,
  impactUnitId,
  type ItemPhase,
  type LinkReason,
  type NotApprovedReason,
  parseUnitId,
  REMOVED_ITEM,
  type SignableCategory,
  type SignatureFocusMove,
  type StageProgress,
  type UnitAddress,
} from "./units";

export const ItemModel = types.model("Item", {
  id: types.identifier,
  kind: types.string,
  content: types.frozen<ItemContent>(),
  /** Items of a basis stage of this item's stage, by id. */
  references: types.array(types.string),
  /** Items of this item's stage, or of another module, by id. */
  dependencies: types.array(types.string),
  /** The revision of each item it references or depends on, as it was last written or signed against. */
  basis: types.optional(types.frozen<Record<string, string>>(), {}),
  /** The last signature on the item; it counts only while it covers the item's current version. */
  signature: types.optional(types.maybeNull(types.frozen<ItemSignature>()), null),
  removal: types.optional(types.maybeNull(types.frozen<Removal>()), null),
});

export type Item = Instance<typeof ItemModel>;

export const StageModel = types.model("Stage", {
  items: types.array(ItemModel),
  /** The version of each item of the stages it builds on, as this stage last took it in. */
  intake: types.map(types.frozen<ItemVersion>()),
  /** The last signature on the coverage of each item it covers, by that item's id. */
  coverages: types.map(types.frozen<CoverageSignature>()),
  /** The last signature on the impact on each item it took in, by that item's id. */
  impacts: types.map(types.frozen<ImpactSignature>()),
  /** When the stage last went from not complete to complete; null while that is unknown, such as after an import without signature times. */
  completedAt: types.optional(types.maybeNull(types.string), null),
});

export type Stage = Instance<typeof StageModel>;

/** One item of another module or of the product level, as a list of its items gives it. */
export interface ListedItem {
  id: string;
  code: string;
  stage: string;
  kind: string;
  /** The name it is shown by, where its kind gives its items names. */
  name: string | null;
  /** The names it is found by for a marked mention. */
  foundBy: readonly string[];
  /** The mark its kind shows with it wherever the page names it; null for none. */
  mark: string | null;
  /** Whether an item's text may mention it. */
  mentionableInItemText: boolean;
}

/** Another module of the project, or the product level, as this module resolves dependencies on and mentions of its items. */
export interface ModuleLookup {
  locateItem(id: string): { version: ItemVersion; kind: string; stage: string; phase: ItemPhase } | null;
  itemStanding(id: string): { approved: boolean; outOfDate: boolean } | null;
  /** Whether that module's item is signable. */
  signable(id: string): boolean;
  codeOf(id: string): string | null;
  /** The name an item is shown by, where its kind gives its items names; null otherwise, or for an item it does not hold. */
  nameOf(id: string): string | null;
  /** The mark an item's kind shows with it wherever the page names it; null for none, or for an item it does not hold. */
  markOf(id: string): string | null;
  /** The labels of an item's kind and stage, as its owner's definition gives them; null for an item it does not hold. */
  labelsOf(id: string): { kind: string; stage: string } | null;
  /** An item's text as it is now, after its kind's prefix, or nothing for an item it does not hold. */
  textOf(id: string): string;
  /** The item a code or id names in that module. */
  itemNamed(name: string): string | null;
  /** Every item of that module not yet removed. */
  listItems(): ListedItem[];
  /** Whether that module's definition of a stage lets an item of every stage depend on the stage's items. */
  everyStageMayDependOn(stage: string): boolean;
  /** Whether that module's definition of a stage keeps the stage's items from other modules. */
  keptFromOtherModules(stage: string): boolean;
  /** That module's items, as a kind's rules read them. */
  reader: ModuleReader;
  /** The items an item of that module depends on, or none for an item it does not hold. */
  dependenciesOf(id: string): readonly string[];
  /** The items of that module out of date because of an item of another module. */
  outOfDateBecauseOf(id: string): string[];
}

/**
 * Another owner of items that this module's items may depend on and mention:
 * another module of the project, following the same workflow, or, with
 * `level` "product", the product level, whose stages follow a workflow of
 * their own.
 */
export interface LinkedModule {
  id: string;
  name: string;
  level?: "product";
  lookup: ModuleLookup;
}

/** An item a text may mark as mentioned, as the list of items for marked mentions offers and finds it. */
export interface MentionCandidate {
  id: string;
  /** Its code, "Module name/CODE" for an item of another module. */
  code: string;
  /** The name it is shown by, where its kind gives its items names. */
  name: string | null;
  /** The names it is found by for a marked mention. */
  foundBy: readonly string[];
  /** The mark its kind shows with it wherever the page names it; null for none. */
  mark: string | null;
  /** Whether it is of the text's own module. */
  ownModule: boolean;
}

/** An item that an item, coverage, impact or marked mention names, of this module or another, as the page names and previews it. */
export interface NamedItem {
  id: string;
  /** The other module, for an item of another module. */
  module: { id: string; name: string } | null;
  code: string;
  /** Its code, or "Module/CODE" for an item of another module, as agents name it. */
  name: string;
  /** How the page shows it: by its name where its kind gives its items names, else as `name`. */
  shownName: string;
  /** The mark its kind shows with it wherever the page names it; null for none. */
  mark: string | null;
  kind: string;
  /** Its text as it is now, after its kind's prefix. */
  text: string;
  stage: string;
  /** The labels of its kind and stage, as the definition of its module, or of the product level, gives them. */
  labels: { kind: string; stage: string };
  phase: ItemPhase;
  approved: boolean;
  /** Whether it is signable, on its own stage in its own module. */
  signable: boolean;
}

/** How the page and the agent interface name an item: its code, or "Module/CODE" for an item of another module than the one read. */
function itemName(code: string, moduleName: string | null): string {
  return moduleName == null ? code : `${moduleName}/${code}`;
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
  /** For a changed item of this module, the version the out-of-date item rests on and the current one, when the former is still known. */
  change: { from: ItemVersion; to: ItemVersion } | null;
}

interface UnitStateBase {
  unitId: string;
  stage: string;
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
  phase: ItemPhase;
  version: ItemVersion;
  revision: string;
  signature: ItemSignature | null;
  /** The revision of each item it references or depends on now. */
  currentBasis: Record<string, string>;
  outOfDateCauses: OutOfDateCause[];
  outOfDate: boolean;
  /** What a signature now would record it as, or null when it would record nothing new. */
  signsAs: SignableCategory | null;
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
  /** The item as it is now, or null once removed. */
  after: ItemVersion | null;
  signature: ImpactSignature | null;
}

export type UnitState = ItemState | CoverageState | ImpactState;

export interface StageSummary {
  stage: string;
  open: boolean;
  progress: StageProgress;
  approved: number;
  total: number;
  /** What in it is signable, each item counted once. */
  signable: Record<SignableCategory, number> & { coverages: number; impacts: number };
}

/** One change a writer makes to the spec: an item added, changed or removed. */
export type ItemChange =
  | {
      type: "add";
      /** The id the added item gets, so the write's other changes can name it; a new one when left out. */
      id?: string;
      stage: string;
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
  proposedForRemoval: string[];
  removalWithdrawn: string[];
  deleted: string[];
  unchanged: string[];
}

/** What reordering a stage did: whether the order changed, and each code that moved. */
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

/** Where items move: another module of the project or the product level, by the id the project gives it, and a stage of it holding their kinds. */
export interface MoveTarget {
  owner: string;
  stage: string;
}

/**
 * How the project moves items of one of its modules, or of the product
 * level, to another, all or none: what a module's store cannot do alone, as
 * it changes the project's other modules.
 */
export type ItemMover = (ids: readonly string[], to: MoveTarget) => void;

/** What a moved item's signature covers: never a revision, so the move counts as a change of the item until it is signed again. */
function movedCovers(covers: string): string {
  return `moved ${covers}`;
}

/**
 * The item a write added by its change number `change`, counting its
 * changes from 1, given the items it added in the order of their changes;
 * undefined when that change adds no item.
 */
export function addedByChange(changes: readonly ItemChange[], added: readonly string[], change: number): string | undefined {
  if (!Number.isInteger(change) || changes[change - 1]?.type !== "add") return undefined;
  return added[changes.slice(0, change - 1).filter(({ type }) => type === "add").length];
}

/** The revision a basis records for an item that no longer exists. */
const MISSING_REVISION = "missing";

/** Where an item may depend on other items, as a refused dependency says. */
const DEPENDENCY_PLACES =
  "an item may depend only on items of its own stage, of a stage of its module that every stage may depend on, of another module in its stage or one it builds on unless that stage keeps its items from other modules, or of a product-level stage that every stage may depend on";

/**
 * A stage's items in the order the page shows them: each of its kinds'
 * items in the order the stage holds them, those not removed first, then
 * the removed ones.
 */
export function shownItemOrder<Item extends { kind: string; removal: Removal | null }>(kinds: readonly { kind: string }[], items: readonly Item[]): Item[] {
  return kinds.flatMap(({ kind }) => [
    ...items.filter((item) => item.kind === kind && phaseOf(item.removal) !== "removed"),
    ...items.filter((item) => item.kind === kind && phaseOf(item.removal) === "removed"),
  ]);
}

/** An item's version: what it holds, apart from its kind, signature and removal. */
export function versionOf(item: ItemVersion): ItemVersion {
  return { content: item.content, references: [...item.references], dependencies: [...item.dependencies] };
}

export function phaseOf(removal: Removal | null): ItemPhase {
  if (removal == null) return "active";
  return removal.signature == null ? "proposed-removal" : "removed";
}

function sameBasis(left: Readonly<Record<string, string>>, right: Readonly<Record<string, string>>): boolean {
  const keys = Object.keys(right);
  return Object.keys(left).length === keys.length && keys.every((key) => left[key] === right[key]);
}

function signatureRecord(signer: Signer, covers: string, set: SetBasis | null): SignatureRecord {
  return { signer, at: new Date().toISOString(), covers, ...(set == null ? {} : { set }) };
}

/** A set an agent proposes for the spec owner to sign in one act: what it rests on, and each unit with what a signature on it covered when the agent reviewed it. */
export interface SetProposal {
  basis: SetBasis;
  units: readonly { unitId: string; covers: string }[];
}

/** Why a unit of a set was left unsigned: it changed since the proposal named it, it is not signable, or its stage's definition does not let it be signed in a set. */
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
        case "records":
          return [field.name, recordsValue(value).map((record) => normalizedRecord(field.fields, record))];
        case "text": {
          const text = keptMentions(textValue(value).trim());
          return [field.name, text === "" ? null : text];
        }
        case "choice": {
          const text = textValue(value).trim();
          return [field.name, text === "" ? null : text];
        }
      }
    }),
  );
}

/** A place in an item, as a problem names it: ", Given step 2, input 1", or "" at the top. */
function placeLabel(path: readonly { entry: string; index: number }[]): string {
  return path.map(({ entry, index }) => `, ${entry} ${index + 1}`).join("");
}

/**
 * The model of one module's spec under a workflow: its stages' items, the
 * signatures on them, and the threads on them. Every state the workflow
 * asks about, such as approval, out of date, coverage, impact and
 * completion, is derived here and only here.
 */
export function workflowModuleModel(workflow: Workflow) {
  return types
    .model("WorkflowModule", {
      stages: types.optional(types.map(StageModel), {}),
      threads: types.optional(types.frozen<Thread[]>(), []),
    })
    .volatile(() => ({
      /** The project's other modules, which dependencies may name. */
      linkedModules: [] as LinkedModule[],
      /** Whether this is an earlier state of the module, shown in a preview, in which nothing is signable. */
      inPreview: false,
      /** The name of the module this is, as the project names it; null for the product level, and while the project has no modules. */
      moduleName: null as string | null,
      /** How the project moves this module's items to another; null where items cannot move, such as in a preview. */
      mover: null as ItemMover | null,
    }))
    .views((self) => {
      const itemsOf = (stage: string): readonly Item[] => self.stages.get(stage)?.items ?? [];

      const index = cachedView(() => {
        const map = new Map<string, { item: Item; stage: string }>();
        for (const stage of workflow.stageIds) {
          for (const item of itemsOf(stage)) map.set(item.id, { item, stage });
        }
        return map;
      });

      const locate = (id: string) => index().get(id) ?? null;

      /** Each item's place among the module's items: by stage, then as its stage holds it. */
      const itemPlaces = cachedView(() => new Map([...index().keys()].map((id, place) => [id, place])));

      const revisionById = keyedView((id: string): string | null => {
        const located = locate(id);
        return located == null ? null : revisionOf(versionOf(located.item));
      });

      /** Every item's code in a stage, worked out in one pass over it. */
      const stageCodes = keyedView((stage: string): ReadonlyMap<string, string> => workflow.codesOf(itemsOf(stage)));

      const codeById = keyedView((id: string): string | null => {
        const located = locate(id);
        return located == null ? null : stageCodes(located.stage).get(id)!;
      });

      /** An item this module's items may link to: its own, or another module's for a dependency. */
      function findLinked(id: string): { version: ItemVersion; kind: string; stage: string; phase: ItemPhase; module: LinkedModule | null } | null {
        const own = locate(id);
        if (own != null) return { version: versionOf(own.item), kind: own.item.kind, stage: own.stage, phase: phaseOf(own.item.removal), module: null };
        for (const linked of self.linkedModules) {
          const found = linked.lookup.locateItem(id);
          if (found != null) return { ...found, module: linked };
        }
        return null;
      }

      const threadsOfUnit = cachedView(() => {
        const map = new Map<string, Thread[]>();
        for (const thread of self.threads) {
          if (thread.unitId != null) map.set(thread.unitId, [...(map.get(thread.unitId) ?? []), thread]);
        }
        return map;
      });

      /**
       * Every thread on a unit, oldest first. Compared by content, so a
       * message in one unit's thread reaches only what reads that unit.
       */
      const threadsOf = keyedView((unitId: string): Thread[] => threadsOfUnit().get(unitId) ?? [], comparer.structural);

      function openThreadOf(unitId: string): Thread | null {
        return threadsOf(unitId).find(({ resolution }) => resolution == null) ?? null;
      }

      /** The threads on a stage itself, open and resolved, oldest first. */
      const threadsOnStage = keyedView(
        (stage: string): Thread[] => self.threads.filter((thread) => thread.unitId == null && thread.stage === stage),
        comparer.structural,
      );

      /** The items of a stage's single kinds, at most one of each, read once for every item that counts them. */
      const singleItems = keyedView((stage: string): Item[] => itemsOf(stage).filter((candidate) => workflow.kind(candidate.kind).single === true), comparer.shallow);

      /** The items of single kinds, `kinds`, that the given stages hold; the workflow lets an item count only single kinds this way. */
      function singleItemsOf(kinds: readonly string[], stages: readonly string[]): string[] {
        return stages.flatMap((stage) => singleItems(stage).filter((candidate) => kinds.includes(candidate.kind)).map(({ id }) => id));
      }

      /** The items of a basis stage an item counts as referencing without listing them: those its fields choose, and the items of single kinds it references. */
      function derivedReferencesOf(kind: string, content: ItemContent): string[] {
        const single = singleItemsOf(workflow.kind(kind).referencesSingle ?? [], workflow.basisStages(workflow.stageOfKind(kind)));
        return [...new Set([...workflow.chosenReferences(kind, content), ...single])];
      }

      /** Every item a version of an item references: those it counts as referencing, then those it lists, each once. */
      function referencesOfVersion(kind: string, version: { content: ItemContent; references: readonly string[] }): string[] {
        return [...new Set([...derivedReferencesOf(kind, version.content), ...version.references])];
      }

      function referencesOf(item: Item): string[] {
        return referencesOfVersion(item.kind, item);
      }

      /**
       * The items an item counts as depending on without listing them: those
       * of its own stage its fields choose, the items of single kinds it
       * depends on, and every item its text marks as mentioned.
       */
      function derivedDependenciesOf(kind: string, content: ItemContent, stage: string, itemId: string | null): string[] {
        const single = singleItemsOf(workflow.kind(kind).dependsOnSingle ?? [], [stage]);
        return [...new Set([...workflow.chosenDependencies(kind, content), ...single, ...workflow.mentionedItems(kind, content)])].filter((id) => id !== itemId);
      }

      /** Every item an item depends on: those it counts as depending on, then those it lists, each once. */
      function dependenciesOf(item: Item): string[] {
        const stage = index().get(item.id)?.stage;
        const derived = stage == null ? [] : derivedDependenciesOf(item.kind, item.content, stage, item.id);
        return [...new Set([...derived, ...item.dependencies])];
      }

      /** The items a version of an item links to, those it lists apart from those it counts as linking to; `itemId` is the item's own id, if it has one. */
      function linksOfVersion(kind: string, version: ItemVersion, itemId: string | null): ItemLinks {
        const references = [...version.references];
        const dependencies = [...version.dependencies];
        return {
          references,
          countedReferences: derivedReferencesOf(kind, version.content).filter((id) => !references.includes(id)),
          dependencies,
          countedDependencies: derivedDependenciesOf(kind, version.content, workflow.stageOfKind(kind), itemId).filter((id) => !dependencies.includes(id)),
        };
      }

      function linksOf(item: Item): string[] {
        return [...new Set([...referencesOf(item), ...dependenciesOf(item)])];
      }

      /** For every item the items of this module link to, those items, in module order, from what each item holds: no item's state is derived. */
      const linkingItems = cachedView((): ReadonlyMap<string, string[]> => {
        const linking = new Map<string, string[]>();
        for (const stage of workflow.stageIds) {
          for (const item of itemsOf(stage)) {
            for (const link of new Set(linksOf(item))) linking.set(link, [...(linking.get(link) ?? []), item.id]);
          }
        }
        return linking;
      });

      function currentBasisOf(item: Item): Record<string, string> {
        return Object.fromEntries(
          linksOf(item).map((id) => {
            const linked = findLinked(id);
            return [id, linked == null ? MISSING_REVISION : revisionOf(linked.version)];
          }),
        );
      }

      function finish<State extends UnitStateBase>(state: Omit<State, "approved">): State {
        return { ...state, approved: state.reasons.length === 0 } as State;
      }

      /**
       * An item's state. Compared by content, like every unit's state: a unit
       * derived again and found as it was stays the very same object, so a
       * change reaches only what reads the units it changes.
       */
      const itemState = keyedView((id: string): ItemState | null => {
        const located = locate(id);
        if (located == null) return null;
        const { item, stage } = located;
        const version = versionOf(item);
        const revision = revisionById(id)!;
        const phase = phaseOf(item.removal);
        const signatureCounts = item.signature?.covers === revision;
        const outOfDateCauses: OutOfDateCause[] = [];
        for (const linkId of linksOf(item)) {
          const linked = findLinked(linkId);
          const reasons: LinkReason[] = [];
          let change: OutOfDateCause["change"] = null;
          if (linked == null || linked.phase === "removed") {
            reasons.push("removed");
          } else {
            if (item.basis[linkId] !== revisionOf(linked.version)) {
              reasons.push("changed");
              // The version rested on is still known when it is the one last signed.
              const signed = linked.module == null ? locate(linkId)?.item.signature?.version : undefined;
              if (signed != null && revisionOf(signed) === item.basis[linkId]) change = { from: signed, to: linked.version };
            }
            const standing = linked.module == null ? itemStanding(linkId) : linked.module.lookup.itemStanding(linkId);
            if (standing?.outOfDate === true) reasons.push("out-of-date");
            else if (standing?.approved !== true) reasons.push("not-approved");
          }
          if (reasons.length > 0) outOfDateCauses.push({ id: linkId, module: linked?.module?.name ?? null, reasons, change });
        }
        const outOfDate = outOfDateCauses.length > 0;
        const openThread = openThreadOf(id);
        const reasons: NotApprovedReason[] = [];
        if (phase !== "removed") {
          if (!signatureCounts) reasons.push("no-signature");
          if (openThread != null) reasons.push("open-thread");
          if (outOfDate) reasons.push("out-of-date");
          if (phase === "proposed-removal") reasons.push("proposed-removal");
        }
        const currentBasis = currentBasisOf(item);
        const signsAs: SignableCategory | null =
          phase === "proposed-removal"
            ? "proposed-removal"
            : phase === "removed"
              ? null
              : item.signature == null
                ? "new"
                : !signatureCounts
                  ? "changed"
                  : !sameBasis(item.basis, currentBasis)
                    ? "out-of-date"
                    : null;
        return finish<ItemState>({
          kind: "item",
          unitId: id,
          itemId: id,
          itemKind: item.kind,
          stage,
          code: codeById(id)!,
          phase,
          version,
          revision,
          signature: item.signature,
          signatureCounts,
          currentBasis,
          outOfDateCauses,
          outOfDate,
          openThread,
          reasons: phase === "removed" ? ["proposed-removal"] : reasons,
          signsAs,
        });
      }, comparer.structural);

      function itemStanding(id: string): { approved: boolean; outOfDate: boolean } | null {
        const state = itemState(id);
        return state == null ? null : { approved: state.approved, outOfDate: state.outOfDate };
      }

      /** The items of a stage that count toward it: everything not yet removed. */
      const countedItems = keyedView((stage: string): Item[] =>
        itemsOf(stage).filter(({ removal }) => phaseOf(removal) !== "removed"),
      );

      const activeItems = keyedView((stage: string): Item[] =>
        itemsOf(stage).filter(({ removal }) => removal == null),
      );

      /** One unit of those a stage's coverages or impacts are derived as, compared by content. */
      function unitOf<State extends UnitStateBase>(kind: "coverage" | "impact", derived: (stage: string) => State[]): (unitId: string) => State | null {
        return keyedView((unitId: string): State | null => {
          const address = parseUnitId(unitId);
          if (address.kind !== kind || !workflow.isStage(address.stage)) return null;
          return derived(address.stage).find((state) => state.unitId === unitId) ?? null;
        }, comparer.structural);
      }

      /** A stage's coverages or impacts, each the object `unitOf` keeps for it. */
      function unitsOf<State extends UnitStateBase>(derived: (stage: string) => State[], one: (unitId: string) => State | null): (stage: string) => State[] {
        return keyedView((stage: string): State[] => derived(stage).map(({ unitId }) => one(unitId)!), comparer.shallow);
      }

      /** A stage's coverages, derived together: each rests on which of the stage's items reference what. */
      const derivedCoverages = keyedView((stage: string): CoverageState[] => {
        const referencingIndex = new Map<string, Item[]>();
        for (const item of activeItems(stage)) {
          for (const reference of referencesOf(item)) {
            referencingIndex.set(reference, [...(referencingIndex.get(reference) ?? []), item]);
          }
        }
        const stored = self.stages.get(stage)?.coverages;
        return workflow.basisStages(stage).flatMap((basis) =>
          activeItems(basis)
            .filter(({ kind }) => workflow.coveredKinds(stage, basis).includes(kind))
            .map((covered) => {
              const referencing = [...(referencingIndex.get(covered.id) ?? [])].sort((left, right) => left.id.localeCompare(right.id));
              const checked = fingerprint({
                item: [covered.id, revisionById(covered.id)],
                referencing: referencing.map(({ id }) => [id, revisionById(id)]),
              });
              const unitId = coverageUnitId(stage, covered.id);
              const signature = stored?.get(covered.id) ?? null;
              const signatureCounts = signature?.covers === checked;
              const openThread = openThreadOf(unitId);
              const reasons: NotApprovedReason[] = [];
              if (!signatureCounts) reasons.push("no-signature");
              if (openThread != null) reasons.push("open-thread");
              return finish<CoverageState>({
                kind: "coverage",
                unitId,
                stage,
                itemId: covered.id,
                covers: checked,
                referencing: referencing.map(({ id }) => id),
                signature,
                signatureCounts,
                openThread,
                reasons,
              });
            }),
        );
      });

      const coverageState = unitOf("coverage", derivedCoverages);
      const coverageStates = unitsOf(derivedCoverages, coverageState);

      /**
       * A stage's impacts, derived together from what it took in and the
       * threads on it. A stage holding no item that is not removed asks for
       * none: nothing in it can rely on a change.
       */
      const derivedImpacts = keyedView((stage: string): ImpactState[] => {
        if (countedItems(stage).length === 0) return [];
        const stored = self.stages.get(stage);
        const asked = new Map<string, ItemVersion | null>();
        for (const [id, taken] of stored?.intake.entries() ?? []) {
          const located = locate(id);
          if (located == null || phaseOf(located.item.removal) === "removed") {
            asked.set(id, taken);
          } else if (revisionById(id) !== revisionOf(taken)) {
            asked.set(id, taken);
          }
        }
        // A signed impact stays while a thread on it is open, so the thread keeps it from counting as approved.
        for (const thread of self.threads) {
          if (thread.resolution != null || thread.stage !== stage || thread.unitId == null) continue;
          const address = parseUnitId(thread.unitId);
          if (address.kind !== "impact" || asked.has(address.itemId)) continue;
          if (stored?.impacts.get(address.itemId) == null) continue;
          asked.set(address.itemId, null);
        }
        // In the order of the items they are on, as coverages are; those on items no longer held last, by id.
        const places = itemPlaces();
        const placeOf = (id: string) => places.get(id) ?? Number.POSITIVE_INFINITY;
        const ordered = [...asked.entries()].sort(([left], [right]) => placeOf(left) - placeOf(right) || left.localeCompare(right));
        return ordered.map(([id, taken]) => {
          const located = locate(id);
          const present = located != null && phaseOf(located.item.removal) !== "removed";
          const after = present ? versionOf(located.item) : null;
          const covers = present ? revisionById(id)! : removedRevision(id);
          const unitId = impactUnitId(stage, id);
          const signature = stored?.impacts.get(id) ?? null;
          const signatureCounts = signature?.covers === covers;
          const openThread = openThreadOf(unitId);
          const reasons: NotApprovedReason[] = [];
          if (!signatureCounts) reasons.push("no-signature");
          if (openThread != null) reasons.push("open-thread");
          return finish<ImpactState>({
            kind: "impact",
            unitId,
            stage,
            itemId: id,
            covers,
            before: taken ?? signature!.before,
            after,
            signature,
            signatureCounts,
            openThread,
            reasons,
          });
        });
      });

      const impactState = unitOf("impact", derivedImpacts);
      const impactStates = unitsOf(derivedImpacts, impactState);

      /** Every unit a stage asks for: its items not yet removed, its coverages and its impacts. */
      const stageUnits = keyedView(
        (stage: string): UnitState[] => [
          ...countedItems(stage).map(({ id }) => itemState(id)!),
          ...coverageStates(stage),
          ...impactStates(stage),
        ],
        comparer.shallow,
      );

      const stageComplete = keyedView((stage: string): boolean =>
        (countedItems(stage).length > 0 || workflow.completeWhileEmpty(stage)) &&
        stageUnits(stage).every(({ approved }) => approved) &&
        threadsOnStage(stage).every(({ resolution }) => resolution != null),
      );

      const stageOpen = keyedView((stage: string): boolean =>
        workflow.upstreamStages(stage).every((upstream) => stageComplete(upstream)),
      );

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
       * Whether a unit is signable: its stage is open, this is not an
       * earlier state shown in a preview, and a signature would record
       * something new. Every offer of a signature, every mark of what is
       * signable and every count of it reads this alone.
       */
      function signable(unitId: string): boolean {
        const state = unitState(unitId);
        if (state == null || self.inPreview || !stageOpen(state.stage)) return false;
        return state.kind === "item" ? state.signsAs != null : !state.signatureCounts;
      }

      /** Whether a unit is signable and its stage's definition lets units like it be signed in a set: items, or coverages and impacts. */
      function signableInSet(unitId: string): boolean {
        if (!signable(unitId)) return false;
        const state = unitState(unitId)!;
        const allowed = workflow.stage(state.stage).signedInSet;
        return state.kind === "item" ? allowed.items : allowed.coveragesAndImpacts;
      }

      /**
       * The reasons a signature now would settle; none unless the unit is
       * signable. Signing a removal removes the item, settling every reason.
       * Signing an item rebases it on the current versions of its links, so
       * out of date settles only when every cause is a change, and never
       * while a link is removed, unapproved or out of date itself.
       */
      function signatureSettles(unitId: string): NotApprovedReason[] {
        const state = unitState(unitId);
        if (state == null || !signable(unitId)) return [];
        if (state.kind !== "item") return ["no-signature"];
        if (state.phase === "proposed-removal") return state.reasons;
        const onlyChanges = state.outOfDateCauses.every(({ reasons }) => reasons.every((reason) => reason === "changed"));
        return state.reasons.filter((reason) => reason === "no-signature" || (reason === "out-of-date" && onlyChanges));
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
            return state.phase === "proposed-removal"
              ? removalRevision(state.version)
              : `${state.revision} ${JSON.stringify(Object.entries(state.currentBasis).sort(([left], [right]) => left.localeCompare(right)))}`;
          case "coverage":
          case "impact":
            return state.covers;
        }
      }

      /** The module as a kind's rules and displays read it. */
      const reader: ModuleReader = {
        item: (id) => {
          const located = locate(id);
          return located == null ? null : readItem(located.item);
        },
        itemsOf: (kind) => {
          if (!workflow.isKind(kind)) return [];
          return itemsOf(workflow.stageOfKind(kind)).filter((item) => item.kind === kind && item.removal == null).map(readItem);
        },
        get productLevel() {
          return self.linkedModules.find(({ level }) => level === "product")?.lookup.reader ?? null;
        },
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
        };
      }

      /** A chosen item, of this module or of the product level, by the field its items field shows, or by its code when that is empty. */
      function chosenName(field: FieldDefinition | undefined, id: string): string {
        const linked = findLinked(id);
        if (linked == null) return "a removed item";
        const shown = field?.type === "items" ? textValue(linked.version.content[field.shows]) : "";
        if (shown !== "") return shown;
        return linked.module == null ? codeById(id)! : (linked.module.lookup.codeOf(id) ?? id);
      }

      function shownParts(kind: string, content: ItemContent): ShownParts {
        const definition = workflow.kind(kind);
        const field = (name: string) => definition.fields.find((candidate) => candidate.name === name);
        return {
          content,
          module: reader,
          text: (name) => textValue(content[name]),
          names: (name) => chosenItems(content[name]).map((id) => chosenName(field(name), id)),
        };
      }

      /** The items each of a kind's top-level items fields chooses, each by its code and its shown name. */
      function chosenOf(kind: string, content: ItemContent): { label: string; items: { id: string; code: string | null; name: string }[] }[] {
        return workflow
          .kind(kind)
          .fields.flatMap((field) => (field.type === "items" ? [field] : []))
          .map((field) => ({
            label: field.label,
            items: chosenItems(content[field.name]).map((id) => ({ id, code: codeById(id), name: chosenName(field, id) })),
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
        itemsOf,
        locate,
        findLinked,
        referencesOf,
        referencesOfVersion,
        dependenciesOf,
        derivedDependenciesOf,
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
        /** An item's text as it is now. */
        textOf(id: string): string {
          const located = locate(id);
          return located == null ? "" : shownText(located.item.kind, located.item.content);
        },
        codeOf: (id: string) => codeById(id),
        revisionOf: (id: string) => revisionById(id),
        versionOf: (id: string): ItemVersion | null => {
          const located = locate(id);
          return located == null ? null : versionOf(located.item);
        },
        itemState,
        itemStanding,
        coverageStates,
        impactStates,
        stageUnits,
        /** Whether a stage holds an item that is not removed: only then does what it took in count. */
        holdsItems: (stage: string) => countedItems(stage).length > 0,
        stageComplete,
        stageOpen,
        unitState,
        signable,
        signableInSet,
        signatureSettles,
        signingCovers,
        openThreadOf,
        currentBasisOf,
        threadsOf,
        threadsOnStage,
        linkingItems,
        /** Every item of the module, in stage order. */
        get allItems(): Item[] {
          return workflow.stageIds.flatMap((stage) => [...itemsOf(stage)]);
        },
      };
    })
    .views((self) => {
      const progress = (stage: string): StageProgress => {
        if (self.stageComplete(stage)) return "complete";
        return self.holdsItems(stage) ? "in-progress" : "empty";
      };

      /**
       * The items of this module out of date because of `id`, which may be of
       * another module: of the items linking to it, those whose state names
       * it as a cause. Compared by content, so a change elsewhere in the
       * module that leaves this list as it was renders nothing that shows it.
       */
      const outOfDateBecauseOf = keyedView(
        (id: string): string[] =>
          (self.linkingItems().get(id) ?? []).filter((dependent) => self.itemState(dependent)?.outOfDateCauses.some((cause) => cause.id === id) === true),
        comparer.structural,
      );

      /** The stages that build on this item's stage and cover its kind, where no item references it. */
      const stagesNotReferencing = keyedView((id: string): string[] => {
        const located = self.locate(id);
        if (located == null || located.item.removal != null) return [];
        return workflow
          .coveringStages(located.item.kind)
          .filter((stage) => self.coverageStates(stage).find(({ itemId }) => itemId === id)?.referencing.length === 0);
      }, comparer.structural);

      /** The item a code or id names in this module, if any. */
      function itemNamed(name: string): string | null {
        if (self.locate(name) != null) return name;
        return self.allItems.find(({ id }) => {
          const code = self.codeOf(id)!;
          return code === name || codesMatch(name, code);
        })?.id ?? null;
      }

      /** This module as another module resolves dependencies on it. */
      const lookup: ModuleLookup = {
        locateItem: (id) => {
          const located = self.locate(id);
          return located == null
            ? null
            : { version: self.versionOf(id)!, kind: located.item.kind, stage: located.stage, phase: phaseOf(located.item.removal) };
        },
        itemStanding: (id) => self.itemStanding(id),
        signable: (id) => self.signable(id),
        codeOf: (id) => self.codeOf(id),
        nameOf: (id) => {
          const located = self.locate(id);
          return located == null ? null : workflow.nameOf(located.item.kind, self.shownParts(located.item.kind, located.item.content));
        },
        markOf: (id) => {
          const located = self.locate(id);
          return located == null ? null : workflow.markOf(located.item.kind);
        },
        labelsOf: (id) => {
          const located = self.locate(id);
          return located == null ? null : { kind: workflow.kind(located.item.kind).label, stage: workflow.stageLabelIn(located.stage, self.moduleName) };
        },
        textOf: (id) => self.textOf(id),
        itemNamed,
        dependenciesOf: (id) => {
          const located = self.locate(id);
          return located == null ? [] : self.dependenciesOf(located.item);
        },
        listItems: () => listedItems(),
        everyStageMayDependOn: (stage) => workflow.isStage(stage) && workflow.everyStageMayDependOn(stage),
        keptFromOtherModules: (stage) => workflow.isStage(stage) && workflow.keptFromOtherModules(stage),
        reader: self.reader,
        outOfDateBecauseOf: (id) => outOfDateBecauseOf(id),
      };

      /** Every item of this module not yet removed, in page order, as another module lists it. */
      const listedItems = cachedView((): ListedItem[] =>
        self.allItems
          .filter(({ removal }) => phaseOf(removal) !== "removed")
          .map(({ id, kind, content }) => ({
            id,
            code: self.codeOf(id)!,
            stage: self.locate(id)!.stage,
            kind,
            name: workflow.nameOf(kind, self.shownParts(kind, content)),
            foundBy: workflow.foundNamesOf(kind, self.shownParts(kind, content)),
            mark: workflow.markOf(kind),
            mentionableInItemText: workflow.mentionableInItemText(kind),
          })),
      );

      /**
       * Whether an item of `stage` may depend on an item found at `place`:
       * one of its own stage; of a stage of its own module whose definition
       * lets every stage depend on it; of another module, in its stage or
       * one it builds on, directly or through other stages, unless that
       * stage's definition keeps its items from other modules; or of a stage
       * of the product level whose definition lets every stage depend on it.
       */
      function mayDependOn(stage: string, place: { stage: string; module: LinkedModule | null }): boolean {
        if (place.module == null) return place.stage === stage || workflow.everyStageMayDependOn(place.stage);
        if (place.module.level === "product") return place.module.lookup.everyStageMayDependOn(place.stage);
        if (place.module.lookup.keptFromOtherModules(place.stage)) return false;
        return place.stage === stage || (workflow.isStage(place.stage) && workflow.buildsOn(stage, place.stage));
      }

      /** Every item an item of a stage may depend on, of this module, another or the product level, none whose removal is signed or, of this module, proposed. */
      const dependableItems = keyedView(
        (stage: string): string[] => [
          ...workflow.stageIds
            .filter((candidate) => mayDependOn(stage, { stage: candidate, module: null }))
            .flatMap((candidate) => self.itemsOf(candidate).filter(({ removal }) => removal == null).map(({ id }) => id)),
          ...self.linkedModules.flatMap((linked) =>
            linked.lookup
              .listItems()
              .filter((listed) => mayDependOn(stage, { stage: listed.stage, module: linked }))
              .map(({ id }) => id),
          ),
        ],
        comparer.structural,
      );

      /**
       * Every item a text of this module may mark as mentioned, of this
       * module in page order, then of each other in module order and page
       * order, none whose removal is signed; with whether an item's text
       * may mention it.
       */
      const mentionCandidates = cachedView((): (MentionCandidate & { mentionableInItemText: boolean })[] => [
        ...listedItems().map(({ id, code, name, foundBy, mark, mentionableInItemText }) => ({ id, code, name, foundBy, mark, ownModule: true, mentionableInItemText })),
        ...self.linkedModules.flatMap((linked) =>
          linked.lookup.listItems().map(({ id, code, name, foundBy, mark, mentionableInItemText }) => ({
            id,
            code: itemName(code, linked.name),
            name,
            foundBy,
            mark,
            ownModule: false,
            mentionableInItemText,
          })),
        ),
      ]);

      /** The items an item's text in a stage may mark as mentioned: of kinds item text may mention, that the item may depend on, apart from itself. */
      const itemTextMentionCandidates = keyedView((place: string): MentionCandidate[] => {
        const [stage, itemId] = JSON.parse(place) as [string, string | null];
        const dependable = new Set(dependableItems(stage));
        return mentionCandidates()
          .filter(({ id, mentionableInItemText }) => mentionableInItemText && id !== itemId && dependable.has(id))
          .map(({ mentionableInItemText: _mentionable, ...candidate }) => candidate);
      }, comparer.structural);

      /**
       * Every unit a stage shows, in the order its tabs show them: its items
       * as `shownItemOrder` orders them, then the stage's coverages and
       * impacts.
       */
      const unitsInShownOrder = keyedView((stage: string): UnitState[] => {
        const items = shownItemOrder(workflow.stage(stage).kinds, self.itemsOf(stage)).map(({ id }) => self.itemState(id)!);
        return [...items, ...self.coverageStates(stage), ...self.impactStates(stage)];
      }, comparer.shallow);

      return {
        stageProgress: progress,
        unitsInShownOrder,
        /** The unit a signature moves the focus to, once given; null when no unit is left to move to. */
        unitAfterSigning({ from, shownBefore, toSignable }: SignatureFocusMove): string | null {
          const index = shownBefore.indexOf(from);
          return (
            [...shownBefore.slice(index + 1), ...shownBefore.slice(0, Math.max(index, 0))].find((unitId) => {
              if (toSignable) return self.signable(unitId);
              return self.unitState(unitId)?.approved === false;
            }) ?? null
          );
        },
        outOfDateBecauseOf,
        itemNamed,
        /** Every item of this module or another that references or depends on `id` and is out of date because of it. */
        dependentsOutOfDate(id: string): { id: string; module: string | null; code: string }[] {
          return [
            ...outOfDateBecauseOf(id).map((dependent) => ({ id: dependent, module: null, code: self.codeOf(dependent)! })),
            ...self.linkedModules.flatMap((module) =>
              module.lookup.outOfDateBecauseOf(id).map((dependent) => ({
                id: dependent,
                module: module.name,
                code: module.lookup.codeOf(dependent) ?? dependent,
              })),
            ),
          ];
        },
        stagesNotReferencing,
        stageSummary(stage: string): StageSummary {
          const units = self.stageUnits(stage);
          const signable = { new: 0, changed: 0, "out-of-date": 0, "proposed-removal": 0, coverages: 0, impacts: 0 };
          for (const unit of units) {
            if (!self.signable(unit.unitId)) continue;
            if (unit.kind === "item") signable[unit.signsAs!] += 1;
            else signable[unit.kind === "coverage" ? "coverages" : "impacts"] += 1;
          }
          return {
            stage,
            open: self.stageOpen(stage),
            progress: progress(stage),
            approved: units.filter(({ approved }) => approved).length,
            total: units.length,
            signable,
          };
        },
        /** Whether every stage of the module is complete. */
        get isComplete(): boolean {
          return workflow.stageIds.every((stage) => self.stageComplete(stage));
        },
        /** Changes whenever a code may come to name another item. */
        get codesVersion(): string {
          return fingerprint(workflow.stageIds.map((stage) => self.itemsOf(stage).map(({ id }) => id))).slice(0, 12);
        },
        /** The stage's threads, open and resolved, oldest first, including those whose unit is gone. */
        threadsOfStage(stage: string): Thread[] {
          return self.threads.filter((thread) => thread.stage === stage);
        },
        /** When a complete stage last became complete; null while it is not complete, or while that is unknown. */
        stageCompletedAt(stage: string): string | null {
          return self.stageComplete(stage) ? (self.stages.get(stage)?.completedAt ?? null) : null;
        },
        /** This module as another module resolves dependencies on it. */
        get lookup(): ModuleLookup {
          return lookup;
        },
        mayDependOn,
        dependableItems,
        /**
         * Every item a thread message of this module may mention: this
         * module's items in page order, then each other module's in module
         * order and page order; none whose removal is signed.
         */
        get messageMentionCandidates(): MentionCandidate[] {
          return mentionCandidates();
        },
        /** The items the text of an item of `stage`, `itemId` or a new one for null, may mark as mentioned. */
        itemTextMentionCandidates(stage: string, itemId: string | null): MentionCandidate[] {
          return itemTextMentionCandidates(JSON.stringify([stage, itemId]));
        },
        /**
         * The item a written name names: a code or id of this module, or,
         * with `otherModules`, "Module name/CODE" of another; or why it
         * names none.
         */
        itemOfName(name: string, otherModules: boolean): { id: string } | { problem: string } {
          const own = itemNamed(name);
          if (own != null) return { id: own };
          const separator = name.lastIndexOf("/");
          if (otherModules && separator > 0) {
            const [moduleName, code] = [name.slice(0, separator), name.slice(separator + 1)];
            const linked = self.linkedModules.find((candidate) => candidate.name === moduleName);
            if (linked == null) return { problem: `there is no other module named ${moduleName}.` };
            const id = linked.lookup.itemNamed(code);
            return id == null ? { problem: `${moduleName} has no item ${code}.` } : { id };
          }
          return { problem: `this module has no item ${name}.` };
        },
        /** How agents name an item of this module or another, by its code, "Module/CODE" for another's; null once it no longer exists. */
        itemNameOf(id: string): string | null {
          const linked = self.findLinked(id);
          return linked == null ? null : itemName((linked.module?.lookup ?? lookup).codeOf(id)!, linked.module?.name ?? null);
        },
        /** An item that an item, coverage or impact of this module, or a marked mention in its threads or item text, names, of this module or another; null once it no longer exists. */
        namedItem(id: string): NamedItem | null {
          const linked = self.findLinked(id);
          if (linked == null) return null;
          const source = linked.module?.lookup ?? lookup;
          const code = source.codeOf(id)!;
          const name = itemName(code, linked.module?.name ?? null);
          return {
            id,
            module: linked.module == null ? null : { id: linked.module.id, name: linked.module.name },
            code,
            name,
            shownName: source.nameOf(id) ?? name,
            mark: source.markOf(id),
            kind: linked.kind,
            text: source.textOf(id),
            stage: linked.stage,
            labels: source.labelsOf(id)!,
            phase: linked.phase,
            approved: source.itemStanding(id)?.approved === true,
            signable: source.signable(id),
          };
        },
      };
    })
    .views((self) => ({
      /** How the page shows an item of this module or another: by its name where its kind gives its items names, else by its code; null once it no longer exists. */
      shownNameOf(id: string): string | null {
        return self.namedItem(id)?.shownName ?? null;
      },
      /** A text with each marked mention as the item it marks is shown, for where the text shows as plain words, such as an option to find by typing. */
      readableText(text: string): string {
        return replaceMentions(text, ({ itemId }) => self.namedItem(itemId)?.shownName ?? REMOVED_ITEM);
      },
      /** What a removed item said when it was removed, as a thread on it keeps it; null for none. */
      removedItemText(itemId: string): string | null {
        return self.threads.find((thread) => thread.removedUnit != null && thread.unitId != null && parseUnitId(thread.unitId).itemId === itemId)?.removedUnit?.text ?? null;
      },
      /** A unit as the page shows it: an item by its shown name, a coverage or an impact by the item it is on. */
      unitShownLabel(unitId: string): string {
        const address = parseUnitId(unitId);
        return unitNamed(address, self.namedItem(address.itemId)?.shownName ?? self.threads.find((thread) => thread.unitId === unitId)?.removedUnit?.name ?? "a removed item");
      },
      /** A unit as agents and kept records name it: an item by its code, a coverage or an impact by the item it is on. */
      unitLabel(unitId: string): string {
        const address = parseUnitId(unitId);
        return unitNamed(address, self.itemNameOf(address.itemId) ?? self.threads.find((thread) => thread.unitId === unitId)?.removedUnit?.name ?? "a removed item");
      },
      /**
       * What is wrong with each marked mention a message holds, one line
       * each; empty when each gives exactly the current code of the item its
       * id names, and each mention of an added item, `[](change:N)`, names an
       * add among `changes`, those sent with the message.
       */
      mentionProblems(text: string, changes: readonly ItemChange[] = []): string[] {
        const ofItems = mentionsIn(text).flatMap(({ writtenAs, itemId }) => {
          const meant = self.namedItem(itemId);
          if (meant?.name === writtenAs) return [];
          const markup = mentionMarkup(writtenAs, itemId);
          if (writtenAs === "") return [`${markup}: it gives no code.`];
          if (meant == null) return [`${markup}: ${itemId} names no item.`];
          return [`${markup}: the code of ${itemId} is ${meant.name}, not ${writtenAs}.`];
        });
        const ofAdded = addedMentionsIn(text).flatMap(({ change }) => {
          const markup = `[](change:${change})`;
          if (change < 1 || change > changes.length) return [`${markup}: change ${change} is not among the item changes sent with this message.`];
          return changes[change - 1]!.type === "add" ? [] : [`${markup}: change ${change} adds no item.`];
        });
        return [...ofItems, ...ofAdded];
      },
      /** Why the answers cannot be given now, or null. */
      answerProblem(answers: readonly ThreadAnswer[]): string | null {
        for (const { threadId, text } of answers) {
          const thread = self.threads.find(({ id }) => id === threadId);
          if (thread == null) return `There is no thread ${threadId}. Read the open threads with get_workflow_state.`;
          if (thread.resolution != null) return `The spec owner resolved thread ${threadId}.`;
          if (!self.stageOpen(thread.stage)) {
            return `Thread ${threadId} is in ${workflow.stage(thread.stage).label}, which is closed until the stages it builds on are complete.`;
          }
          if (text.trim().length === 0) return `The reply to thread ${threadId} is empty.`;
        }
        return null;
      },
      /** Why the changes cannot be made, one line per problem; empty when they can. */
      dependencyProblems(ids: readonly string[]): string[] {
        const problems: string[] = [];
        // Dependencies may cross modules, so a cycle is followed through every module of the project.
        const dependenciesOf = (id: string): readonly string[] => {
          const own = self.locate(id);
          if (own != null) return self.dependenciesOf(own.item);
          return self.linkedModules.map((linked) => linked.lookup.dependenciesOf(id)).find((found) => found.length > 0) ?? [];
        };
        for (const id of ids) {
          const located = self.locate(id);
          if (located == null) continue;
          const name = self.codeOf(id)!;
          for (const dependency of located.item.dependencies) {
            if (dependency === id) {
              problems.push(`${name} depends on itself.`);
              continue;
            }
            const linked = self.findLinked(dependency);
            if (linked == null || linked.phase === "removed") {
              problems.push(`${name} depends on ${dependency}, which is not an item of this project.`);
              continue;
            }
            if (!self.mayDependOn(located.stage, linked)) problems.push(`${name} depends on ${self.itemNameOf(dependency)}, which it may not: ${DEPENDENCY_PLACES}.`);
          }
          // A mention of an item since removed stays, shown as a mention of a removed item; a new one is checked with the item's links.
          for (const mentioned of workflow.mentionedItems(located.item.kind, located.item.content)) {
            const linked = self.findLinked(mentioned);
            if (mentioned === id || linked == null || linked.phase === "removed") continue;
            if (!self.mayDependOn(located.stage, linked)) problems.push(`${name}'s text mentions ${self.itemNameOf(mentioned)}, which it may not depend on: ${DEPENDENCY_PLACES}.`);
          }
          // Only dependencies can form a cycle; references always point to earlier stages.
          const seen = new Set<string>();
          const reaches = (from: string): boolean => {
            for (const next of dependenciesOf(from)) {
              if (next === id) return true;
              if (seen.has(next)) continue;
              seen.add(next);
              if (reaches(next)) return true;
            }
            return false;
          };
          if (reaches(id)) problems.push(`${name}'s dependencies form a cycle.`);
        }
        return problems;
      },
      /**
       * The problems of items as written, by the rules of their kinds: a
       * value a field does not offer where it sits, and the kind's own check.
       * Checked once a whole set of changes is applied, so no order of the
       * changes matters.
       */
      kindProblems(ids: readonly string[]): string[] {
        return ids.flatMap((id) => {
          const located = self.locate(id);
          if (located == null) return [];
          const { item } = located;
          const definition = workflow.kind(item.kind);
          const name = self.codeOf(id)!;
          const problems: string[] = [];
          for (const placed of placedFields(definition.fields, item.content)) {
            const { field } = placed;
            if (!("offered" in field) || field.offered == null) continue;
            const chosen = field.type === "items" ? chosenItems(placed.value) : textValue(placed.value) === "" ? [] : [textValue(placed.value)];
            if (chosen.length === 0) continue;
            const offer = field.offered({ content: item.content, path: placed.path, record: placed.record, module: self.reader });
            for (const value of chosen) {
              if (offer.values.includes(value)) continue;
              const shown = field.type === "items" ? self.itemNameOf(value) ?? value : `"${value}"`;
              problems.push(`${name}${placeLabel(placed.path)}: ${field.label} cannot be ${shown}: ${offer.rule}`);
            }
          }
          problems.push(...(definition.check?.(item.content, self.reader, id) ?? []).map((problem) => `${name}: ${problem}`));
          return problems;
        });
      },
    }))
    .actions((self) => {
      function stageNode(stage: string): Stage {
        let node = self.stages.get(stage);
        if (node == null) {
          self.stages.set(stage, {});
          node = self.stages.get(stage)!;
        }
        return node;
      }

      /** Give a signable unit the signature a signer gives it now, as what `set` rests on when it is given in a set. */
      function signUnit(unitId: string, signer: Signer, set: SetBasis | null): void {
        const state = self.unitState(unitId)!;
        const node = stageNode(state.stage);
        switch (state.kind) {
          case "item": {
            const item = self.locate(state.itemId)!.item;
            if (state.phase === "proposed-removal") {
              item.removal = { signature: { ...signatureRecord(signer, removalRevision(state.version), set), version: state.version } };
              break;
            }
            item.signature = { ...signatureRecord(signer, state.revision, set), version: state.version, basis: state.currentBasis };
            item.basis = state.currentBasis;
            break;
          }
          case "coverage": {
            node.coverages.set(state.itemId, {
              ...signatureRecord(signer, state.covers, set),
              item: { id: state.itemId, version: self.versionOf(state.itemId)! },
              referencing: state.referencing.map((id) => ({ id, version: self.versionOf(id)! })),
            });
            break;
          }
          case "impact": {
            node.impacts.set(state.itemId, { ...signatureRecord(signer, state.covers, set), before: state.before, after: state.after });
            if (state.after == null) node.intake.delete(state.itemId);
            else node.intake.set(state.itemId, state.after);
            break;
          }
        }
      }

      function requireOpen(stage: string, doing: string): void {
        if (!self.stageOpen(stage)) {
          const waitingFor = workflow
            .upstreamStages(stage)
            .filter((upstream) => !self.stageComplete(upstream))
            .map((upstream) => workflow.stage(upstream).label);
          throw new UserFacingError(
            `${workflow.stage(stage).label} is closed to ${doing} until ${waitingFor.join(" and ")} ${waitingFor.length === 1 ? "is" : "are"} complete.`,
          );
        }
      }

      /**
       * A write takes in every item of the stages it builds on that the stage
       * has not taken in yet; a write to a stage that held no item takes each
       * in afresh, as it is now.
       */
      function takeIn(stage: string, afresh: boolean): void {
        const node = stageNode(stage);
        if (afresh) node.intake.clear();
        for (const upstream of workflow.upstreamStages(stage)) {
          for (const item of self.itemsOf(upstream)) {
            if (item.removal != null || node.intake.has(item.id)) continue;
            node.intake.set(item.id, self.versionOf(item.id)!);
          }
        }
      }

      function markThreadsRemoved(unitIds: ReadonlySet<string>): void {
        if (!self.threads.some(({ unitId }) => unitId != null && unitIds.has(unitId))) return;
        self.threads = self.threads.map((thread) =>
          thread.unitId != null && unitIds.has(thread.unitId) && thread.removedUnit == null
            ? { ...thread, removedUnit: { name: self.unitLabel(thread.unitId), text: self.textOf(parseUnitId(thread.unitId).itemId) } }
            : thread,
        );
      }

      /** Delete an item from its stage, keeping its threads readable from the stage. */
      function deleteItem(id: string): void {
        const located = self.locate(id)!;
        const unitIds = new Set([id]);
        for (const stage of workflow.stageIds) {
          unitIds.add(coverageUnitId(stage, id));
          unitIds.add(impactUnitId(stage, id));
        }
        markThreadsRemoved(unitIds);
        for (const stage of workflow.stageIds) {
          const node = self.stages.get(stage);
          if (node == null) continue;
          node.coverages.delete(id);
        }
        stageNode(located.stage).items.remove(located.item);
      }

      /** Forget the version of an item that no longer exists, which stages building on it took in. */
      function forgetIntake(id: string): void {
        for (const node of self.stages.values()) node.intake.delete(id);
      }

      /**
       * Every item whose removal is signed leaves its stage once no stage
       * holding items still asks for an impact on its removal. Run after
       * every write and signature, so an item also leaves once the last
       * stage waiting on it empties.
       */
      function settleRemovals(): void {
        const removed = [...self.stages.values()].flatMap((node) => node.items.filter((item) => phaseOf(item.removal) === "removed").map(({ id }) => id));
        for (const id of removed) {
          if (workflow.stageIds.some((stage) => self.holdsItems(stage) && self.stages.get(stage)?.intake.has(id) === true)) continue;
          deleteItem(id);
        }
      }

      /** What is wrong with each marked mention a text field holds: one that gives a code or name gives the current one of the item its id names. */
      function textMentionProblems(text: string, label: string): string[] {
        return mentionsIn(text).flatMap(({ writtenAs, itemId }) => {
          if (writtenAs === "") return [];
          const meant = self.namedItem(itemId);
          const markup = mentionMarkup(writtenAs, itemId);
          if (meant == null) return [`${label}: ${markup}: ${itemId} names no item.`];
          return meant.name === writtenAs || meant.shownName === writtenAs ? [] : [`${label}: ${markup}: the code of ${itemId} is ${meant.name}, not ${writtenAs}.`];
        });
      }

      /** A record's problems against its fields: unknown fields, values of the wrong shape, required fields left empty, a choice outside its options, a marked mention giving another code. */
      function shapeProblems(fields: readonly FieldDefinition[], content: RecordContent, name: string, entry: string): string[] {
        const problems: string[] = [];
        const known = new Set(fields.map((field) => field.name));
        for (const key of Object.keys(content)) {
          if (!known.has(key)) problems.push(`${name}: ${entry} has no field ${key}; it has ${[...known].join(", ")}.`);
        }
        for (const field of fields) {
          const value = content[field.name] ?? null;
          const label = `${name}: ${field.label}`;
          const isTexts = Array.isArray(value) && value.every((part) => typeof part === "string");
          switch (field.type) {
            case "items": {
              const chosenKind = workflow.kind(field.of);
              if (value != null && !isTexts) problems.push(`${label} must be a list of ${chosenKind.plural.toLowerCase()}.`);
              else if (field.required && chosenItems(value).length === 0) problems.push(`${name} is missing ${field.label}: choose ${field.single ? "one" : "at least one"} ${chosenKind.label.toLowerCase()}.`);
              else if (field.single && chosenItems(value).length > 1) problems.push(`${label} chooses one ${chosenKind.label.toLowerCase()} only.`);
              break;
            }
            case "texts":
              if (value != null && !isTexts) problems.push(`${label} must be a list of texts.`);
              else if (textsValue(value).some((part) => part.trim().length === 0)) problems.push(`${label} has an empty entry.`);
              else if (field.required && textsValue(value).length === 0) problems.push(`${name} is missing ${field.label}: give at least one.`);
              break;
            case "flag":
              if (value != null && typeof value !== "boolean") problems.push(`${label} must be true or false.`);
              break;
            case "record": {
              const record = recordValue(value);
              if (value != null && (record == null || typeof value !== "object")) problems.push(`${label} must be an object of its fields.`);
              else if (record == null || isEmptyValue(record)) {
                if (field.required) problems.push(`${name} is missing ${field.label}.`);
              } else problems.push(...shapeProblems(field.fields, record, `${name}, ${field.label.toLowerCase()}`, field.label.toLowerCase()));
              break;
            }
            case "records": {
              const records = recordsValue(value);
              if (value != null && (!Array.isArray(value) || records.length !== value.length)) problems.push(`${label} must be a list of objects, one per ${field.entry}.`);
              else if (field.required && records.length === 0) problems.push(`${name} is missing ${field.label}: give at least one ${field.entry}.`);
              else records.forEach((record, index) => problems.push(...shapeProblems(field.fields, record, `${name}, ${field.entry} ${index + 1}`, `a ${field.entry}`)));
              break;
            }
            case "text":
            case "choice":
              if (value != null && typeof value !== "string") problems.push(`${label} must be text.`);
              else if (textValue(value).trim().length === 0) {
                if (field.required) problems.push(`${name} is missing ${field.label}.`);
              } else if (field.type === "choice" && !field.options.includes(textValue(value).trim())) {
                problems.push(`${label} must be one of ${field.options.join(", ")}.`);
              } else if (field.type === "text") {
                problems.push(...textMentionProblems(textValue(value), label));
              }
              break;
          }
        }
        return problems;
      }

      function contentProblems(kind: string, content: ItemContent, name: string): string[] {
        return shapeProblems(workflow.kind(kind).fields, content, name, `a ${workflow.kind(kind).label.toLowerCase()}`);
      }

      /** The content as stored: every field of its kind, at any depth. */
      function normalizedContent(kind: string, content: ItemContent): ItemContent {
        return normalizedRecord(workflow.kind(kind).fields, content);
      }

      /**
       * The problems of an item's links: the items its fields choose, its
       * references and its dependencies. A link it did not hold before must
       * name an item that is not removed; `before` lists those it held.
       */
      function linkProblems(
        stage: string,
        kind: string,
        content: ItemContent,
        references: readonly string[],
        dependencies: readonly string[],
        before: ReadonlySet<string>,
        itemId: string | null,
        name: string,
      ): string[] {
        const problems: string[] = [];
        const definition = workflow.kind(kind);
        const basis = workflow.basisStages(stage);
        const chosenKinds = workflow.chosenKinds(kind);
        const check = (reference: string, expectedKind: string | null, label: string) => {
          const located = self.locate(reference);
          if (located == null) {
            if (!before.has(reference)) problems.push(`${label} names ${reference}, which is not an item of this module.`);
            return;
          }
          const code = self.codeOf(reference);
          if (expectedKind != null && located.item.kind !== expectedKind) {
            problems.push(`${label} chooses ${code}, but it is a ${workflow.kind(located.item.kind).label.toLowerCase()}, not a ${workflow.kind(expectedKind).label.toLowerCase()}.`);
          } else if (expectedKind == null && chosenKinds.includes(located.item.kind)) {
            const field = itemsFields(definition.fields).find((candidate) => candidate.of === located.item.kind)!;
            problems.push(`${name} lists ${code} in its references; a ${definition.label.toLowerCase()} names its ${workflow.kind(located.item.kind).plural.toLowerCase()} in ${field.label} instead, and counts as referencing them.`);
          } else if (expectedKind == null && (definition.referencesSingle ?? []).includes(located.item.kind)) {
            problems.push(`${name} lists ${code} in its references; it counts as referencing it already, so leave it out.`);
          }
          if (before.has(reference)) return;
          const allowed = expectedKind != null && workflow.stageOfKind(expectedKind) === stage ? [stage] : basis;
          if (!allowed.includes(located.stage)) {
            problems.push(
              allowed.length === 0
                ? `${name} cannot reference ${code}: ${workflow.stage(stage).label} builds on no stage.`
                : `${label} names ${code}, which is not in ${allowed.map((id) => workflow.stage(id).label).join(" or ")}.`,
            );
          } else if (located.item.removal != null) {
            problems.push(`${label} names ${code}, which is removed.`);
          }
        };
        /** An item an items field that chooses the product level's items too chooses there: of its kind, in a stage every stage may depend on, and not removed. */
        const checkOfProductLevel = (reference: string, expectedKind: string, label: string) => {
          const productLevel = self.linkedModules.find(({ level }) => level === "product");
          const located = productLevel?.lookup.locateItem(reference) ?? null;
          if (productLevel == null || located == null) {
            if (!before.has(reference)) problems.push(`${label} names ${self.itemNameOf(reference) ?? reference}, which is not an item of this module or of the product level.`);
            return;
          }
          const code = self.itemNameOf(reference);
          if (located.kind !== expectedKind) {
            problems.push(`${label} chooses ${code}, but it is not a ${workflow.kind(expectedKind).label.toLowerCase()}.`);
          } else if (before.has(reference)) {
            return;
          } else if (!self.mayDependOn(stage, { stage: located.stage, module: productLevel })) {
            problems.push(`${label} names ${code}, which no item of this module may depend on.`);
          } else if (located.phase !== "active") {
            problems.push(`${label} names ${code}, which is removed.`);
          }
        };
        for (const placed of placedFields(definition.fields, content)) {
          if (placed.field.type !== "items") continue;
          const label = `${name}${placeLabel(placed.path)}: ${placed.field.label}`;
          const chosen = chosenItems(placed.value);
          if (new Set(chosen).size !== chosen.length) problems.push(`${label} chooses an item twice.`);
          for (const reference of chosen) {
            if (placed.field.productLevelToo === true && self.locate(reference) == null) checkOfProductLevel(reference, placed.field.of, label);
            else check(reference, placed.field.of, label);
          }
        }
        if (new Set(references).size !== references.length) problems.push(`${name} references an item twice.`);
        for (const reference of references) check(reference, null, `${name}'s references`);
        const mentionable = new Set(self.itemTextMentionCandidates(stage, itemId).map(({ id }) => id));
        for (const mentioned of workflow.mentionedItems(kind, content)) {
          if (before.has(mentioned) || mentionable.has(mentioned)) continue;
          const shown = self.itemNameOf(mentioned);
          problems.push(
            shown == null
              ? `${name}'s text mentions ${mentioned}, which is not an item of this project.`
              : `${name}'s text mentions ${shown}, which it may not: item text mentions only items of kinds whose definition lets it, other than the item itself, that the item may depend on.`,
          );
        }
        const derived = new Set(self.derivedDependenciesOf(kind, content, stage, itemId));
        for (const dependency of dependencies) {
          if (derived.has(dependency)) {
            problems.push(`${name} lists ${self.codeOf(dependency)} in its dependencies; it counts as depending on it already, so leave it out.`);
          }
        }
        const referencedKinds = new Set(
          self.referencesOfVersion(kind, { content, references }).flatMap((id) => {
            const located = self.locate(id);
            return located == null || phaseOf(located.item.removal) === "removed" ? [] : [located.item.kind];
          }),
        );
        const broken = (definition.mustReference ?? []).filter(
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
          problems.push(`${name} references no ${named} of this module; reference at least one${because}.`);
        }
        for (const refused of definition.mayNotReference ?? []) {
          if (referencedKinds.has(refused)) {
            problems.push(`${name} references a ${workflow.kind(refused).label.toLowerCase()}; a ${definition.label.toLowerCase()} references none.`);
          }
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
       * are set once every item the write adds exists.
       */
      function createAdded(change: Extract<ItemChange, { type: "add" }>, outcome: ChangeOutcome, label: string, single: boolean): string[] {
        if (!workflow.isStage(change.stage)) return [`${label}: there is no stage ${change.stage}.`];
        const stage = workflow.stage(change.stage);
        if (!stage.kinds.some(({ kind }) => kind === change.kind)) {
          return [`${label}: ${stage.label} holds ${stage.kinds.map(({ kind }) => kind).join(", ")}, not ${change.kind}.`];
        }
        const definition = workflow.kind(change.kind);
        const name = addedName(change, label, single);
        const shapeProblems = contentProblems(change.kind, change.content, name);
        if (shapeProblems.length > 0) return shapeProblems;
        const problems: string[] = [];
        if (definition.single && self.itemsOf(change.stage).some(({ kind, removal }) => kind === change.kind && removal == null)) {
          problems.push(`${name}: ${stage.label} already has its ${definition.label.toLowerCase()}; change it instead.`);
        }
        if (!self.stageOpen(change.stage)) problems.push(`${name}: ${stage.label} is closed until the stages it builds on are complete.`);
        if (change.id != null && self.locate(change.id) != null) problems.push(`${name}: another item already has the id ${change.id}.`);
        if (problems.length > 0) return problems;
        const item = ItemModel.create({ id: change.id ?? uuid(), kind: change.kind, content: normalizedContent(change.kind, change.content), references: [], dependencies: [] });
        const afresh = !self.holdsItems(change.stage);
        stageNode(change.stage).items.push(item);
        takeIn(change.stage, afresh);
        outcome.added.push(item.id);
        return [];
      }

      function applyChange(change: ItemChange, outcome: ChangeOutcome, label: string, single: boolean, addedId: string | undefined): string[] {
        if (change.type === "add") {
          if (addedId == null) return [];
          const item = self.locate(addedId)!.item;
          const problems = linkProblems(change.stage, change.kind, item.content, change.references, change.dependencies, new Set(), addedId, addedName(change, label, single));
          if (problems.length > 0) return problems;
          item.references = cast([...change.references]);
          item.dependencies = cast([...change.dependencies]);
          return [];
        }
        const located = self.locate(change.item);
        if (located == null) return [`${label}: there is no item ${change.item}.`];
        const { item, stage } = located;
        const name = self.codeOf(item.id)!;
        const phase = phaseOf(item.removal);
        if (!self.stageOpen(stage)) return [`${name} is in ${workflow.stage(stage).label}, which is closed until the stages it builds on are complete.`];
        if (phase === "removed") return [`${name} is removed.`];
        if (change.type === "remove") {
          if (phase === "proposed-removal") return [`${name} is already proposed for removal.`];
          if (item.signature == null) {
            const id = item.id;
            deleteItem(id);
            outcome.deleted.push(id);
            forgetIntake(id);
            return [];
          }
          item.removal = { signature: null };
          outcome.proposedForRemoval.push(item.id);
          return [];
        }
        const merged = { ...item.content, ...(change.content ?? {}) } as ItemContent;
        const shapeProblems = contentProblems(item.kind, merged, name);
        if (shapeProblems.length > 0) return shapeProblems;
        const content = normalizedContent(item.kind, merged);
        const references = change.references ?? [...item.references];
        const dependencies = change.dependencies ?? [...item.dependencies];
        const problems = linkProblems(stage, item.kind, content, references, dependencies, new Set([...self.referencesOf(item), ...self.dependenciesOf(item)]), item.id, name);
        if (problems.length > 0) return problems;
        const before = self.revisionOf(item.id);
        const withdrawn = phase === "proposed-removal";
        if (withdrawn) {
          item.removal = null;
          outcome.removalWithdrawn.push(item.id);
        }
        if (revisionOf({ content, references, dependencies }) === before) {
          if (!withdrawn) outcome.unchanged.push(item.id);
          return [];
        }
        item.content = content;
        item.references = cast(references);
        item.dependencies = cast(dependencies);
        item.basis = self.currentBasisOf(item);
        takeIn(stage, false);
        outcome.changed.push(item.id);
        return [];
      }

      /**
       * Apply a write's changes: first add every item it adds, holding its
       * content, then apply each change in order, an added item's links
       * among them, so any change may name an item the write adds; then
       * rest every item the write added or changed on what it links to as
       * the write leaves it.
       */
      function applyAll(changes: readonly ItemChange[]): { outcome: ChangeOutcome; problems: string[] } {
        const outcome: ChangeOutcome = { added: [], changed: [], proposedForRemoval: [], removalWithdrawn: [], deleted: [], unchanged: [] };
        const single = changes.length === 1;
        const addedIds = new Map<number, string>();
        const problems = changes.flatMap((change, index) => {
          if (change.type !== "add") return [];
          const before = outcome.added.length;
          const found = createAdded(change, outcome, `Change ${index + 1}`, single);
          if (outcome.added.length > before) addedIds.set(index, outcome.added.at(-1)!);
          return found;
        });
        problems.push(...changes.flatMap((change, index) => applyChange(change, outcome, `Change ${index + 1}`, single, addedIds.get(index))));
        for (const id of [...outcome.added, ...outcome.changed]) {
          const item = self.locate(id)!.item;
          item.basis = self.currentBasisOf(item);
        }
        problems.push(...self.dependencyProblems([...outcome.added, ...outcome.changed]));
        if (problems.length === 0) problems.push(...self.kindProblems([...outcome.added, ...outcome.changed]));
        return { outcome, problems };
      }

      function addMessage(threadId: string, message: Thread["messages"][number]): void {
        self.threads = self.threads.map((thread) =>
          thread.id === threadId ? { ...thread, messages: [...thread.messages, message] } : thread,
        );
      }

      /** Refuses a message, naming each one, when a marked mention is wrong; see mentionProblems. */
      function checkMentions(text: string, changes: readonly ItemChange[] = []): void {
        const problems = self.mentionProblems(text, changes);
        if (problems.length > 0) throw new UserFacingError(problems.join("\n"));
      }

      /** A message's text as it is kept, once its marked mentions pass. */
      function keptMessage(text: string): string {
        checkMentions(text);
        return keptMessageText(text);
      }

      /**
       * Posts each answer, its marked mentions already checked, each mention
       * of an added item tied to the item its change added, with the
       * annotations its writer gives, kept and never read here.
       */
      function postAnswers(answers: readonly ThreadAnswer[], author: ThreadAuthor, changes: readonly ItemChange[] = [], added: readonly string[] = []) {
        for (const { threadId, text, annotations } of answers) {
          const tied = replaceAddedMentions(text, ({ change }) => mentionMarkup("", addedByChange(changes, added, change)!));
          addMessage(threadId, {
            id: uuid(),
            author,
            text: keptMessageText(tied),
            at: new Date().toISOString(),
            ...(changes.length > 0 ? { withChanges: true as const } : {}),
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

      return {
        setLinkedModules(modules: LinkedModule[]) {
          self.linkedModules = modules;
        },
        /** Name the module this is, as the project names it; null for the product level, and while the project has no modules. */
        nameModule(name: string | null) {
          self.moduleName = name;
        },
        /** Give how the project moves this module's items to another. */
        setMover(mover: ItemMover | null) {
          self.mover = mover;
        },
        /**
         * Move items, all or none, to a stage of another module or of the
         * product level that holds their kinds, as a module's definition asks:
         * the project takes them out of this module and puts them in there.
         */
        moveItems(ids: string[], to: MoveTarget) {
          if (self.mover == null) throw new UserFacingError("Items cannot be moved here.");
          self.mover(ids, to);
        },
        /**
         * Take items out of this module for another, all or none, with the
         * threads on them, and return them. An item proposed for removal,
         * one that references items, and one another item references stay.
         * The stage each leaves asks for an impact on it as on its removal,
         * as does each stage that took it in.
         */
        takeOut(ids: string[]): MovedItem[] {
          const problems = ids.flatMap((id) => {
            const located = self.locate(id);
            if (located == null) return [`There is no item ${id}.`];
            const name = self.codeOf(id)!;
            if (located.item.removal != null) return [`${name} is proposed for removal.`];
            if (located.item.references.length > 0 || self.referencesOf(located.item).length > 0) return [`${name} references items of its module, which it cannot keep elsewhere.`];
            const referencing = (self.linkingItems().get(id) ?? []).filter((other) => self.referencesOf(self.locate(other)!.item).includes(id));
            return referencing.length === 0 ? [] : [`${name} is referenced by ${referencing.map((other) => self.codeOf(other)).join(", ")}.`];
          });
          if (problems.length > 0) throw new UserFacingError(problems.join("\n"));
          const moving = new Set(ids);
          const moved: MovedItem[] = ids.map((id) => {
            const { item } = self.locate(id)!;
            return { id, kind: item.kind, content: item.content, dependencies: [...item.dependencies], signature: item.signature, threads: self.threads.filter(({ unitId }) => unitId === id) };
          });
          self.threads = self.threads.filter(({ unitId }) => unitId == null || !moving.has(unitId));
          for (const id of ids) {
            const located = self.locate(id)!;
            stageNode(located.stage).intake.set(id, self.versionOf(id)!);
            deleteItem(id);
          }
          return moved;
        },
        /**
         * Put items another module, or the product level, took out into a
         * stage of this one, keeping their ids and threads. Each counts as
         * changed until it is signed again. Throws every problem the items
         * have here, by the same rules as a write.
         */
        putIn(stage: string, moved: readonly MovedItem[]) {
          if (!workflow.isStage(stage)) throw new UserFacingError(`There is no stage ${stage}.`);
          const definition = workflow.stage(stage);
          const misplaced = moved.filter(({ kind }) => !definition.kinds.some((held) => held.kind === kind));
          if (misplaced.length > 0) throw new UserFacingError(`${definition.label} holds no ${misplaced.map(({ kind }) => kind).join(", ")}.`);
          const taken = moved.filter(({ id }) => self.locate(id) != null);
          if (taken.length > 0) throw new UserFacingError(`Items ${taken.map(({ id }) => id).join(", ")} are here already.`);
          const afresh = !self.holdsItems(stage);
          const node = stageNode(stage);
          for (const { id, kind, content, dependencies, signature } of moved) {
            node.items.push(
              ItemModel.create({ id, kind, content, references: [], dependencies: [...dependencies], signature: signature == null ? null : { ...signature, covers: movedCovers(signature.covers) } }),
            );
            node.intake.delete(id);
          }
          self.threads = [...self.threads, ...moved.flatMap(({ threads }) => threads.map((thread) => ({ ...thread, stage })))];
          takeIn(stage, afresh);
          const ids = moved.map(({ id }) => id);
          for (const id of ids) {
            const { item } = self.locate(id)!;
            item.basis = self.currentBasisOf(item);
          }
          const problems = moved.flatMap(({ id, kind, content, dependencies }) => linkProblems(stage, kind, content, [], dependencies, new Set(), id, self.codeOf(id)!));
          problems.push(...self.dependencyProblems(ids));
          if (problems.length === 0) problems.push(...self.kindProblems(ids));
          if (problems.length > 0) throw new UserFacingError(problems.join("\n"));
        },
        /** Mark this as an earlier state of the module, shown in a preview. */
        markInPreview() {
          self.inPreview = true;
        },
        /**
         * Delete every item whose removal is signed, as if every impact on
         * its removal were settled. For a copy of the module that leaves out
         * signatures, where a removal could not stand unsigned.
         */
        deleteRemovedItems() {
          const removed = [...self.stages.values()].flatMap((node) =>
            node.items.filter((item) => phaseOf(item.removal) === "removed").map(({ id }) => id),
          );
          for (const id of removed) {
            forgetIntake(id);
            deleteItem(id);
          }
        },
        /**
         * Write, change and remove items, all or none. Items are named by
         * id; an item written gets the current versions of what it links to
         * as its basis, and an item written exactly as it was is left as it
         * was. Throws every problem at once. The threads it answers are
         * checked against the module as the write leaves it.
         */
        writeItems(changes: ItemChange[], replies: { answers: readonly ThreadAnswer[]; author: ThreadAuthor } | null = null): ChangeOutcome {
          const answering = replies?.answers ?? [];
          const answerProblem = self.answerProblem(answering);
          if (answerProblem != null) throw new UserFacingError(answerProblem);
          // The answers' marked mentions name items as they are before the write.
          for (const { text } of answering) checkMentions(text, changes);
          // A write never builds on what it changes itself: a stage and a stage building on it change in separate writes.
          const touched = [
            ...new Set(changes.flatMap((change) => {
              const stage = change.type === "add" ? change.stage : self.locate(change.item)?.stage;
              return stage != null && workflow.isStage(stage) ? [stage] : [];
            })),
          ];
          for (const later of touched) {
            const earlier = touched.find((stage) => workflow.buildsOn(later, stage));
            if (earlier == null) continue;
            const [earlierLabel, laterLabel] = [workflow.stage(earlier).label, workflow.stage(later).label];
            throw new UserFacingError(
              `This write changes ${earlierLabel} and ${laterLabel}, which builds on it. Change ${earlierLabel} first; change ${laterLabel} once ${earlierLabel} is complete again.`,
            );
          }
          const trial = getType(self).create(getSnapshot(self)) as unknown as {
            setLinkedModules(modules: LinkedModule[]): void;
            writeItemsUnchecked(changes: ItemChange[]): { outcome: ChangeOutcome; problems: string[] };
            answerProblem(answers: readonly ThreadAnswer[]): string | null;
          };
          trial.setLinkedModules(self.linkedModules);
          const { problems } = trial.writeItemsUnchecked(changes);
          if (problems.length > 0) throw new UserFacingError(problems.join("\n"));
          // Each answer passed above, so one that fails now is in a stage this write closes.
          const closed = answering.find((answer) => trial.answerProblem([answer]) != null);
          if (closed != null) {
            const label = workflow.stage(self.threads.find(({ id }) => id === closed.threadId)!.stage).label;
            throw new UserFacingError(
              `This write closes ${label}, where thread ${closed.threadId} is. Write without answering it, and answer it once ${label} is open again.`,
            );
          }
          const { outcome } = applyAll(changes);
          settleRemovals();
          if (replies != null) postAnswers(replies.answers, replies.author, changes, outcome.added);
          return outcome;
        },
        /** Apply changes as far as they go, returning their problems: for a trial copy only. */
        writeItemsUnchecked(changes: ItemChange[]) {
          return applyAll(changes);
        },
        /**
         * Put a stage's items in the given order, all or none. The order names
         * every item of the stage once, by id, and changes no item's content.
         * Only codes, which are positions, move.
         */
        reorderItems(stage: string, itemIds: readonly string[]): ReorderOutcome {
          if (!workflow.isStage(stage)) throw new UserFacingError(`There is no stage ${stage}.`);
          const definition = workflow.stage(stage);
          requireOpen(stage, "reordering");
          const items = self.itemsOf(stage);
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
          stageNode(stage).items.replace(ordered);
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
          const state = self.unitState(unitId);
          if (state == null) throw new UserFacingError("That no longer exists.");
          requireOpen(state.stage, "signing");
          if (self.signingCovers(unitId) !== shown) {
            throw new UserFacingError(`${self.unitLabel(unitId)} changed since it was shown, so it was not signed. Read it again, then sign.`);
          }
          if (!self.signable(unitId)) return;
          signUnit(unitId, signer, null);
          settleRemovals();
        },
        /**
         * Sign in one act each unit of a set an agent proposes that can be
         * signed in a set and is still as the agent reviewed it, recording
         * what the set rests on; every other unit stays unsigned.
         */
        signSet(proposal: SetProposal, signer: Signer = SPEC_OWNER): SetOutcome {
          const outcome: SetOutcome = { signed: [], unsigned: [] };
          for (const { unitId, covers } of proposal.units) {
            if (!self.signable(unitId)) outcome.unsigned.push({ unitId, reason: "not-signable" });
            else if (!self.signableInSet(unitId)) outcome.unsigned.push({ unitId, reason: "not-in-set" });
            else if (self.signingCovers(unitId) !== covers) outcome.unsigned.push({ unitId, reason: "changed" });
            else {
              signUnit(unitId, signer, proposal.basis);
              outcome.signed.push(unitId);
            }
          }
          settleRemovals();
          return outcome;
        },
        /** Return an item changed since its last signature, or proposed for removal, to the version that signature covers. */
        restoreSigned(itemId: string) {
          const state = self.itemState(itemId);
          if (state == null || state.signature == null || state.phase === "removed") throw new UserFacingError("There is no signed version to return to.");
          requireOpen(state.stage, "writing");
          const item = self.locate(itemId)!.item;
          const signed = state.signature.version;
          // Returning an item already as signed, such as twice in a row, changes nothing.
          if (state.phase === "active" && revisionOf(signed) === state.revision) return;
          item.removal = null;
          item.content = signed.content;
          item.references = cast([...signed.references]);
          item.dependencies = cast([...signed.dependencies]);
          item.basis = state.signature.basis;
        },
        /** The spec owner writes a message on a unit: a new thread, or the next message of its open one. Returns the thread's id. */
        messageUnit(unitId: string, text: string): string {
          const state = self.unitState(unitId);
          if (state == null) throw new UserFacingError("That no longer exists.");
          requireOpen(state.stage, "new messages");
          if (text.trim().length === 0) throw new UserFacingError("Write a message.");
          const message = { id: uuid(), author: SPEC_OWNER, text: keptMessage(text), at: new Date().toISOString() };
          const open = self.openThreadOf(unitId);
          if (open != null) {
            addMessage(open.id, message);
            return open.id;
          }
          const thread: Thread = { id: uuid(), unitId, stage: state.stage, removedUnit: null, messages: [message], resolution: null };
          self.threads = [...self.threads, thread];
          return thread.id;
        },
        /**
         * The spec owner opens a thread on a stage itself: always a new
         * thread of its own, its message with the annotations another module
         * gives it. Returns the thread's id.
         */
        openStageThread(stage: string, text: string, annotations?: ThreadMessage["annotations"]): string {
          if (!workflow.isStage(stage)) throw new UserFacingError(`There is no stage ${stage}.`);
          requireOpen(stage, "new threads");
          if (text.trim().length === 0) throw new UserFacingError("Write a message.");
          const message: ThreadMessage = { id: uuid(), author: SPEC_OWNER, text: keptMessage(text), at: new Date().toISOString(), ...(annotations == null ? {} : { annotations }) };
          const thread: Thread = { id: uuid(), unitId: null, stage, removedUnit: null, messages: [message], resolution: null };
          self.threads = [...self.threads, thread];
          return thread.id;
        },
        /** The spec owner replies in an open thread, including one whose unit is gone. */
        replyAsSpecOwner(threadId: string, text: string) {
          const thread = openThread(threadId);
          requireOpen(thread.stage, "thread replies");
          if (text.trim().length === 0) throw new UserFacingError("Write a reply.");
          addMessage(threadId, { id: uuid(), author: SPEC_OWNER, text: keptMessage(text), at: new Date().toISOString() });
        },
        /** The spec owner resolves a thread; only the spec owner does. */
        resolveThread(threadId: string) {
          const thread = openThread(threadId);
          requireOpen(thread.stage, "resolving threads");
          self.threads = self.threads.map((candidate) =>
            candidate.id === threadId ? { ...candidate, resolution: { at: new Date().toISOString() } } : candidate,
          );
        },
        /** Another than the spec owner replies, with no changes, each answer with the annotations it gives; a reply with changes is part of writeItems. */
        answerThreads(answers: ThreadAnswer[], author: ThreadAuthor) {
          const problem = self.answerProblem(answers);
          if (problem != null) throw new UserFacingError(problem);
          for (const { text } of answers) checkMentions(text);
          postAnswers(answers, author);
        },
      };
    })
    .actions((self) => {
      const completeStages = () => workflow.stageIds.filter((stage) => self.stageComplete(stage));
      return {
        /** Record that each of `stages` became complete now. */
        recordCompletions(stages: readonly string[]) {
          const at = new Date().toISOString();
          for (const stage of stages) {
            if (self.stages.get(stage) == null) self.stages.set(stage, {});
            self.stages.get(stage)!.completedAt = at;
          }
        },
        /**
         * Whatever action of the module's makes a stage complete, a signature,
         * a resolved thread, a removal settling or a write, records when.
         */
        afterCreate() {
          addMiddleware(self, (call, next) => {
            if (call.id !== call.rootId || call.name.startsWith("@") || NOT_RECORDING_COMPLETIONS.has(call.name)) return next(call);
            const before = new Set(completeStages());
            const result = next(call);
            const reached = completeStages().filter((stage) => !before.has(stage));
            if (reached.length > 0) (self as unknown as { recordCompletions(stages: readonly string[]): void }).recordCompletions(reached);
            return result;
          });
        },
      };
    });
}

/**
 * The actions after which a stage that became complete is not recorded as
 * becoming so then: reading another state in, linking the other modules,
 * which only shows a completion they already held, marking an earlier state
 * shown in a preview, and the recording itself.
 */
const NOT_RECORDING_COMPLETIONS = new Set(["recordCompletions", "setLinkedModules", "nameModule", "setMover", "markInPreview", "afterCreate"]);

export type WorkflowModuleModel = ReturnType<typeof workflowModuleModel>;
export type WorkflowModule = Instance<WorkflowModuleModel>;
