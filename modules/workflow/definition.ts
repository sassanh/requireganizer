import { capitalized } from "utilities";

import { formatCode } from "./fragmentCodes";
import type { NameForms } from "./nameForms";
import { chosenItems, type FieldValue, type ItemContent, type RecordContent, recordsValue, recordValue, textValue } from "./records";
import { mentionsIn } from "./threads";

/** One item of the module, as a rule of a kind reads it. */
export interface ReadItem {
  id: string;
  kind: string;
  code: string;
  content: ItemContent;
  /** Every item it references, those its items fields choose included. */
  references: readonly string[];
  /** Its text as every view of it shows it. */
  text: string;
  /** How the page shows it: by its name where its kind gives its items names, else by its code. */
  shownName: string;
  /** Its name in each form a marked mention may show it in, where its kind gives them; null otherwise. */
  nameForms: NameForms | null;
}

/** Whether a scope is a module or the product level. */
export enum ScopeLevel {
  Module = "module",
  Product = "product",
}

/** The module's items, as a kind's rules read them. */
export interface ModuleReader {
  /** Any item in a register of the module, removed or not. */
  item(id: string): ReadItem | null;
  /** Any item in a register of its project, removed or not, whichever scope holds it, one that takes no part in the project now included: for naming it, never for offering it. */
  linked(id: string): ReadItem | null;
  /** The items of a kind that are not removed. */
  itemsOf(kind: string): ReadItem[];
  /** Whether it is a module or the product level, as its project holds it: a module while it takes part in no project, as the one module of a project without modules. */
  readonly level: ScopeLevel;
  /**
   * The product level of the project, read the same way; null for a
   * project without modules.
   */
  readonly productLevel: ModuleReader | null;
  /** The id its project holds it under; null while it takes part in no project. */
  readonly id: string | null;
  /** The modules taking part in its project, itself among them when it is one, in the order the page lists them, each read the same way. */
  readonly modules: readonly ModuleReader[];
  /** Every module its project holds, those that take no part in the project now included: for following what they hold, never for offering them. */
  readonly heldModules: readonly ModuleReader[];
  /** Whether its items may depend on the items of `module`, another module its project holds, as the project's scope dependencies say. */
  dependsOn(module: ModuleReader): boolean;
}

/** Where a field sits in an item being written, for a rule that narrows the values it offers. */
export interface FieldPlace {
  /** The whole item's content. */
  content: ItemContent;
  /** The records enclosing the field, outermost first: the records field holding each, its entry's name, its index there, and the record. */
  path: readonly { field: string; entry: string; index: number; record: RecordContent }[];
  /** The record holding the field: the item's content at the top. */
  record: RecordContent;
  module: ModuleReader;
}

/** The values a field offers at one place, and the rule that decides them, as a refusal states it. */
export interface Offer {
  values: readonly string[];
  rule: string;
}

interface FieldBase {
  /** The key the field has in an item's content. */
  name: string;
  label: string;
  /** What the field holds, as a writer of the item is told. */
  description: string;
  /** Whether an item is refused without a value for it: for a list, without at least one entry. */
  required: boolean;
}

/** Free text. */
export interface TextFieldDefinition extends FieldBase {
  type: "text";
  /**
   * Words shown in front of the value, which the value does not repeat. The
   * first of a kind's fields with a prefix also puts it in front of the
   * item's display.
   */
  prefix?: string;
  /** The only texts it may hold where it sits, when they depend on the rest of the item. */
  offered?: (place: FieldPlace) => Offer;
  /**
   * Whether its text is plain words, read as written, such as a name an
   * item is shown or found by: it holds no marked mention. A text that is
   * not may mark items as mentioned.
   */
  plain?: boolean;
  /**
   * Another text field of the same record whose text the editor fills it
   * from, as `fill` makes it, while it is empty or still holds what `fill`
   * made of that field's text; the writer may write it otherwise.
   */
  filledFrom?: { field: string; fill: (text: string) => string };
}

/** One of a fixed list of values, such as a priority. */
export interface ChoiceFieldDefinition extends FieldBase {
  type: "choice";
  options: readonly string[];
  /** The option a new item starts with, if any. */
  initial?: string;
  /** Whether each option is shown with a visual cue of its own, telling the options apart at a glance. */
  cued?: boolean;
  /** The options it offers where it sits, when they depend on the rest of the item. */
  offered?: (place: FieldPlace) => Offer;
}

/** Yes or no, stored as true or false; it is never missing. */
export interface FlagFieldDefinition extends FieldBase {
  type: "flag";
  required: false;
}

/** A list of short texts, none empty, such as words. */
export interface TextsFieldDefinition extends FieldBase {
  type: "texts";
}

/**
 * A choice of items of one kind, by id: of a basis stage, which the item
 * counts as referencing, or of a register whose items an item of its own
 * register may depend on, its own included, which it counts as depending
 * on, so its links never list them again.
 */
export interface ItemsFieldDefinition extends FieldBase {
  type: "items";
  /** The kind of the items chosen. */
  of: string;
  /** The text field of a chosen item that names it where the item is shown. */
  shows: string;
  /** Whether it chooses at most one item. */
  single?: boolean;
  /**
   * Whether it also chooses items of its kind that other scopes hold and
   * the item may depend on, as its register's register kind says, which the
   * item counts as depending on; it chooses only its own scope's when left
   * out.
   */
  otherScopesToo?: boolean;
  /** The items it offers where it sits, by id, when they depend on the rest of the item. */
  offered?: (place: FieldPlace) => Offer;
}

/** One module of the project, by its id, shown by its current name. */
export interface ModuleFieldDefinition extends FieldBase {
  type: "module";
  /** The modules it offers where it sits, by id, when they depend on the rest of the item; every module of the project when left out. */
  offered?: (place: FieldPlace) => Offer;
}

/** One record with fields of its own, or none. */
export interface RecordFieldDefinition extends FieldBase {
  type: "record";
  fields: readonly FieldDefinition[];
}

/** A field a one-of may hold: a text, a choice, or one item, optional since only the one chosen holds a value. */
export type AlternativeFieldDefinition = (TextFieldDefinition | ChoiceFieldDefinition | (ItemsFieldDefinition & { single: true })) & { required: false };

/**
 * Exactly one of its alternatives, or none: a record holding the chosen
 * alternative's field alone, under that alternative's name.
 */
export interface OneOfFieldDefinition extends FieldBase {
  type: "one of";
  alternatives: readonly AlternativeFieldDefinition[];
}

/** A list of records, each with the same fields of its own. */
export interface RecordsFieldDefinition extends FieldBase {
  type: "records";
  /** The singular name of one record, such as "input". */
  entry: string;
  fields: readonly FieldDefinition[];
}

/** A field of an item's content, as its kind declares it. */
export type FieldDefinition =
  | TextFieldDefinition
  | ChoiceFieldDefinition
  | FlagFieldDefinition
  | TextsFieldDefinition
  | ItemsFieldDefinition
  | ModuleFieldDefinition
  | RecordFieldDefinition
  | OneOfFieldDefinition
  | RecordsFieldDefinition;

/** The fields a record of a field holds: a record's fields, or a one-of's alternatives; none for a field holding no record. */
export function nestedFields(field: FieldDefinition): readonly FieldDefinition[] {
  switch (field.type) {
    case "record":
    case "records":
      return field.fields;
    case "one of":
      return field.alternatives;
    default:
      return [];
  }
}

/**
 * A content's own fields with their values, each one-of as the alternative
 * it holds, so that an alternative reads as the same field would at the top;
 * a one-of holding none is left out.
 */
export function ownFieldValues(fields: readonly FieldDefinition[], content: RecordContent): { field: FieldDefinition; value: FieldValue }[] {
  return fields.flatMap((field) => {
    const value = content[field.name] ?? null;
    if (field.type !== "one of") return [{ field, value }];
    const record = recordValue(value);
    return field.alternatives.flatMap((alternative) => (record == null || record[alternative.name] == null ? [] : [{ field: alternative, value: record[alternative.name]! }]));
  });
}

/** A field as it sits in an item's content: its definition, its value, and the records enclosing it. */
export interface PlacedField {
  field: FieldDefinition;
  value: FieldValue;
  path: FieldPlace["path"];
  record: RecordContent;
}

/** Every field of a content at any depth, records' fields after the field holding them. */
export function placedFields(fields: readonly FieldDefinition[], content: RecordContent, path: FieldPlace["path"] = []): PlacedField[] {
  return fields.flatMap((field): PlacedField[] => {
    const value = content[field.name] ?? null;
    const placed: PlacedField = { field, value, path, record: content };
    switch (field.type) {
      case "record":
      case "one of": {
        const record = recordValue(value);
        return [placed, ...(record == null ? [] : placedFields(nestedFields(field), record, path))];
      }
      case "records":
        return [
          placed,
          ...recordsValue(value).flatMap((record, index) => placedFields(field.fields, record, [...path, { field: field.name, entry: field.entry, index, record }])),
        ];
      default:
        return [placed];
    }
  });
}

/** The name of each field a content holds, at any depth, that the fields given do not have there. */
export function unknownFields(fields: readonly FieldDefinition[], content: RecordContent): string[] {
  const known = new Map(fields.map((field) => [field.name, field] as const));
  return Object.entries(content).flatMap(([name, value]) => {
    const field = known.get(name);
    if (field == null) return [name];
    const record = recordValue(value);
    return (record == null ? recordsValue(value) : [record]).flatMap((nested) => unknownFields(nestedFields(field), nested));
  });
}

/** Every items field of a list of fields, at any depth. */
export function itemsFields(fields: readonly FieldDefinition[]): ItemsFieldDefinition[] {
  return fields.flatMap((field) => {
    if (field.type === "items") return [field];
    return itemsFields(nestedFields(field));
  });
}

/** The id of every module a content names, at any depth. */
export function namedModules(fields: readonly FieldDefinition[], content: RecordContent): string[] {
  return placedFields(fields, content).flatMap(({ field, value }) => (field.type === "module" && textValue(value).trim() !== "" ? [textValue(value).trim()] : []));
}

/** A place in an item, as a problem names it: ", Given step 2, input 1", or "" at the top. */
export function placeLabel(path: readonly { entry: string; index: number }[]): string {
  return path.map(({ entry, index }) => `, ${entry} ${index + 1}`).join("");
}

/** How the values of a content that name items are replaced: each items field's value by a `Named`, and each text field's text, which may mark items as mentioned; each given the records enclosing it. */
export interface NamingValuesMap<Named> {
  items(value: FieldValue, field: ItemsFieldDefinition, path: FieldPlace["path"]): Named;
  text(text: string, field: TextFieldDefinition, path: FieldPlace["path"]): string;
}

/** A content whose items fields' values are each a `Named`, at any depth. */
export type NamedContent<Named> = { readonly [field: string]: FieldValue | Named | NamedContent<Named> | readonly NamedContent<Named>[] };

/** The content with each value naming items, at any depth, replaced: such as each item's id by how an agent names it, or back. */
export function mapNamingValues<Named>(fields: readonly FieldDefinition[], content: RecordContent, map: NamingValuesMap<Named>, path: FieldPlace["path"] = []): NamedContent<Named> {
  const known = new Map(fields.map((field) => [field.name, field] as const));
  return Object.fromEntries(
    Object.entries(content).map(([name, value]) => {
      const field = known.get(name);
      switch (field?.type) {
        case "items":
          return [name, map.items(value, field, path)];
        case "text":
          return [name, typeof value === "string" ? map.text(value, field, path) : value];
        case "record":
        case "one of": {
          const record = recordValue(value);
          return [name, record == null ? value : mapNamingValues(nestedFields(field), record, map, path)];
        }
        case "records":
          return [
            name,
            Array.isArray(value) && recordsValue(value).length === value.length
              ? recordsValue(value).map((record, index) => mapNamingValues(field.fields, record, map, [...path, { field: field.name, entry: field.entry, index, record }]))
              : value,
          ];
        default:
          return [name, value];
      }
    }),
  );
}

/** An item's content as it is shown: each field's value, and the module it reads other items from. */
export interface ShownParts {
  /** A text or choice field's value, a module field's module by its current name, or "" when it has none. */
  text(field: string): string;
  /** The names of the items an items field chooses. */
  names(field: string): string[];
  content: ItemContent;
  module: ModuleReader;
}

/**
 * Kinds of a basis stage of which an item must reference at least one item,
 * of any of them; with `when`, only an item whose choice field holds that
 * option, such as a requirement whose type is constraint.
 */
export interface ReferenceRule {
  kinds: readonly string[];
  when?: { field: string; is: string };
}

/** Whether a reference rule applies to an item with this content. */
export function referenceRuleApplies(rule: ReferenceRule, content: ItemContent): boolean {
  return rule.when == null || textValue(content[rule.when.field]) === rule.when.is;
}

/** The items a reference rule applies to, as words after "whose", such as "type is constraint"; null for every item. */
export function referenceRuleCondition(rule: ReferenceRule, fields: readonly FieldDefinition[]): string | null {
  if (rule.when == null) return null;
  const { field, is } = rule.when;
  return `${(fields.find(({ name }) => name === field)?.label ?? field).toLowerCase()} is ${is}`;
}

/**
 * How the items of a kind are named, where its definition gives them names:
 * each item is shown by its name, never its code, and found by its names for
 * a marked mention. Both are read from the item as it is shown, so a name
 * made of another item's name follows that item.
 */
export interface ItemNames {
  /** The name an item is shown by; never empty for an item its kind accepts. */
  shownBy(parts: ShownParts): string;
  /** The names an item is found by for a marked mention. */
  foundBy(parts: ShownParts): readonly string[];
  /**
   * Its name in each form a marked mention shows it in, where the kind's
   * items are mentioned in a sentence by one form of their name: each
   * marked mention of such an item then gives one of the forms.
   */
  forms?(parts: ShownParts): NameForms;
}

/** One kind of item a register holds, such as user stories. */
export interface ItemKindDefinition {
  kind: string;
  /** The singular name, such as "User story". */
  label: string;
  /** The plural name, such as "User stories". */
  plural: string;
  /**
   * The prefix of its items' codes, such as "US". A kind with `single`
   * holds at most one item, whose code is the prefix alone.
   */
  code: string;
  single?: boolean;
  /** The question its items answer, as its definition states it: the first of its published rules. */
  question: string;
  /** Its own published rules, each a sentence, after its question; every kind also publishes the shared rules. */
  rules: readonly string[];
  fields: readonly FieldDefinition[];
  /** Single kinds of its own register whose item every item of this kind counts as depending on, without listing it. */
  dependsOnSingle?: readonly string[];
  /**
   * The item's problems that span fields or items, beyond each field's
   * own, each a sentence the writer can act on. Every save checks them.
   */
  check?(content: ItemContent, module: ModuleReader, itemId: string): string[];
  /** The item as one text, after its kind's prefix if it has one, as every view of it shows it; choice fields show beside it. */
  display(parts: ShownParts): string;
  /** Short marks shown beside the item, such as that a test starts from a direct setup. */
  marks?(parts: ShownParts): string[];
  /** The fields of one item of this kind, as a writer sends them, to show the shape. */
  example?: Readonly<Record<string, unknown>>;
  /** Whether an item's text may hold marked mentions of its items; none may when left out. */
  mentionableInItemText?: boolean;
  /** How its items are named, where they have names; shown by their codes when left out. */
  names?: ItemNames;
}

/** A kind of item a stage holds: what its items cover and reference of the stages the stage builds on. */
export interface StageItemKindDefinition extends ItemKindDefinition {
  /** Kinds of a basis stage whose items' coverage its items give: the coverage of each such item is asked in its stage. */
  covers?: readonly string[];
  /** What an item must reference, through its references or an items field: each entry that applies to it, at least one item of any of its kinds. */
  mustReference?: readonly ReferenceRule[];
  /** Kinds of a basis stage whose items an item never references. */
  mayNotReference?: readonly string[];
  /** Single kinds of a basis stage whose item every item of this kind counts as referencing, without listing it. */
  referencesSingle?: readonly string[];
}

/**
 * Which scope holds an item that a dependency names. For an item of the
 * product level, its own scope is the product level, so both hold.
 */
export enum DependencyScope {
  /** The depending item's own scope. */
  OwnScope = "own scope",
  ProductLevel = "product level",
  /** Another scope that the depending item's own scope lets its items depend on, as the project's scope dependencies say: a scope that is neither. */
  ScopeItMayDependOn = "scope it may depend on",
}

/** Which registers hold an item that a dependency names. */
export enum DependableRegisters {
  /** The depending item's own register. */
  OwnRegister = "own register",
  /** Any register of its own register's register kind. */
  OwnRegisterKind = "own register kind",
  /** Any register of a register kind other than stage. */
  NotStages = "not stages",
  /** Only for an item of a stage: its own stage or a stage its own stage builds on, directly or through other stages. */
  OwnStageOrOneItBuildsOn = "own stage or one it builds on",
}

/** Which registers of those scopes hold an item that an item of a register other than a stage depends on. */
type NonStageDependableRegisters = Exclude<DependableRegisters, DependableRegisters.OwnStageOrOneItBuildsOn>;

/** One place an item of a register may depend on items of: registers of some scopes. */
export interface DependencyPlace<Registers extends DependableRegisters = NonStageDependableRegisters> {
  registers: Registers;
  scopes: readonly DependencyScope[];
}

/** What every register kind gives: its name, and what the items of its registers may depend on. */
interface RegisterKindBase<Registers extends DependableRegisters> {
  /** Its name in a published rule, such as "domain model". */
  name: string;
  /** The places whose items the items of its registers may depend on, and no other. */
  dependencies: readonly DependencyPlace<Registers>[];
}

/** The brand only the stage register kind carries. */
const STAGE_REGISTER_KIND_BRAND: unique symbol = Symbol("stage register kind");

/** A register kind other than stage, as a module defines it. */
export interface RegisterKind extends RegisterKindBase<NonStageDependableRegisters> {
  readonly [STAGE_REGISTER_KIND_BRAND]?: never;
}

/** The stage register kind's own type, which only `STAGE_REGISTER_KIND` has. */
interface StageRegisterKind extends RegisterKindBase<DependableRegisters> {
  readonly [STAGE_REGISTER_KIND_BRAND]: true;
}

/** The register kind of a stage. */
export const STAGE_REGISTER_KIND: StageRegisterKind = {
  [STAGE_REGISTER_KIND_BRAND]: true,
  name: "stage",
  dependencies: [
    { registers: DependableRegisters.NotStages, scopes: [DependencyScope.OwnScope, DependencyScope.ProductLevel, DependencyScope.ScopeItMayDependOn] },
    { registers: DependableRegisters.OwnRegister, scopes: [DependencyScope.OwnScope] },
    { registers: DependableRegisters.OwnStageOrOneItBuildsOn, scopes: [DependencyScope.ScopeItMayDependOn, DependencyScope.ProductLevel] },
  ],
};

/** A register of any register kind. One that is not a stage is never closed, and complete while empty. */
interface RegisterBase<Kind extends ItemKindDefinition, OwnRegisterKind extends RegisterKind | StageRegisterKind> {
  id: string;
  registerKind: OwnRegisterKind;
  label: string;
  kinds: readonly Kind[];
  /** Whether its items, and whether its coverages and impacts, can be signed in a set an agent proposes. */
  signedInSet: { items: boolean; coveragesAndImpacts: boolean };
  /**
   * Whether the page names the register of a module's item after the
   * module that holds it, such as "Finance's glossary"; by its label
   * alone when left out.
   */
  namedByModule?: boolean;
}

/**
 * A stage: a register of the stage register kind, the one register kind on
 * the chain. Only a stage builds on stages, covers kinds of their items,
 * asks for coverages and impacts, is open or closed, and needs an item to
 * be complete.
 */
export interface StageDefinition extends RegisterBase<StageItemKindDefinition, StageRegisterKind> {
  /** The stages it builds on directly. Which kinds of their items it covers, its kinds say. */
  buildsOn: readonly string[];
}

/** A part of a module or of the product level that holds items of given kinds, written, discussed and signed. */
export type RegisterDefinition = StageDefinition | (RegisterBase<ItemKindDefinition, RegisterKind> & { buildsOn?: never });

/** Whether a register is a stage: whether its register kind carries the stage register kind's brand. */
export function isStageDefinition(register: RegisterDefinition): register is StageDefinition {
  return register.registerKind[STAGE_REGISTER_KIND_BRAND] === true;
}

/** How a published rule names a scope another scope lets its items depend on, when the workflow's definition gives no words of its own. */
const SCOPE_IT_MAY_DEPEND_ON_WORDS = "a scope its own scope lets it depend on";

/** The limit that keeps dependencies from closing a cycle, as one clause: what a refused dependency and the published rules say. */
export const SELF_DEPENDENCY_LIMIT = "no item may depend on itself, directly or through the items it depends on";

/** A list of words joined as a sentence lists them: "a", "a or b", "a, b or c". */
function listed(words: readonly string[], separator: string, last: string): string {
  return words.length <= 1 ? (words[0] ?? "") : `${words.slice(0, -1).join(separator)}${last}${words.at(-1)}`;
}

/**
 * The limit on which items an item of a register of a register kind,
 * named `name`, may depend on, as one clause of a published rule, worded
 * from the same places the system checks a dependency against.
 */
function dependencyLimit(name: string, places: readonly DependencyPlace<DependableRegisters>[], scopeWords: Readonly<Record<DependencyScope, string>>): string {
  const registersWords = (registers: DependableRegisters): string => {
    switch (registers) {
      case DependableRegisters.OwnRegister:
        return `its own ${name}`;
      case DependableRegisters.OwnRegisterKind:
        return `a ${name}`;
      case DependableRegisters.NotStages:
        return "a register that is not a stage";
      case DependableRegisters.OwnStageOrOneItBuildsOn:
        return `its own ${name} or a stage it builds on, directly or through other stages`;
    }
  };
  if (places.length === 0) return `an item of a ${name} depends on no item`;
  const clauses = places.map(({ registers, scopes }) => `${registersWords(registers)}, of ${listed(scopes.map((scope) => scopeWords[scope]), ", ", " or ")}`);
  return `an item of a ${name} may depend only on an item of ${listed(clauses, "; ", "; or ")}`;
}

/** One item of a kind as its published rules show it: its text as shown, and what it holds that its text does not show. */
export interface KindExample {
  text: string;
  /** Such as its references, or a requirement's type. */
  details?: string;
}

/** An item of another kind, or a wrong item of the same kind, that could pass for an item of a kind. */
export interface KindTrap {
  /** The kind the item is of. */
  kind: string;
  text: string;
  /** One sentence: which question it answers, and why that is not the question of the kind it could pass for; for a wrong item of the same kind, what is wrong with it. */
  why: string;
}

/** The examples published with a kind's rules. */
export interface KindExamples {
  /** One item of the kind. */
  good: KindExample;
  /**
   * For each other kind held by its register, by a stage its register
   * builds on or by a stage building on its register, one item of that
   * kind that could pass for an item of this kind; and any item of this
   * kind written as something it is not, or against its rules.
   */
  traps: readonly KindTrap[];
}

/** A kind's published rules, the same for every writer and every signer: its question first, then its own rules, the shared rules and its examples. */
export interface PublishedRules {
  question: string;
  rules: readonly string[];
  shared: readonly string[];
  examples: KindExamples;
}

/** The registers of a module, each stage after the stages it builds on, and the examples published with each kind's rules. */
export interface WorkflowDefinition {
  registers: readonly RegisterDefinition[];
  /** By kind. */
  examples: Readonly<Record<string, KindExamples>>;
  /**
   * How a published rule names a scope another scope lets its items depend
   * on, in the words of the module that decides which scopes those are, such
   * as "a module its own module depends on"; generic words when left out.
   */
  scopeItMayDependOnWords?: string;
}

/** The stages a register builds on directly: none for a register that is not a stage. */
function basisOf(register: RegisterDefinition): readonly string[] {
  return isStageDefinition(register) ? register.buildsOn : [];
}

/** The kinds held by a register, by the stages it builds on directly and by the stages building on it directly. */
function neighbourKinds(registers: readonly RegisterDefinition[], register: RegisterDefinition): Set<string> {
  const neighbours = registers.filter(
    (candidate) => candidate.id === register.id || basisOf(register).includes(candidate.id) || basisOf(candidate).includes(register.id),
  );
  return new Set(neighbours.flatMap((candidate) => candidate.kinds.map(({ kind }) => kind)));
}

/** Where an item that a dependency names is: its register, as the workflow of the scope that holds it defines it, and that scope, as rules read it. */
export interface DependencyTarget {
  register: RegisterDefinition;
  scope: ModuleReader;
}

/** Questions about a workflow definition that every part of the engine asks the same way. */
export class Workflow {
  readonly definition: WorkflowDefinition;
  private readonly registersById: Map<string, RegisterDefinition>;
  private readonly kindsByName: Map<string, { kind: ItemKindDefinition; register: RegisterDefinition }>;
  private readonly upstreamCache = new Map<string, readonly string[]>();
  /** The items each stored content mentions, by the content, which never changes once stored. */
  private readonly mentionsCache = new WeakMap<ItemContent, readonly string[]>();

  constructor(definition: WorkflowDefinition) {
    this.definition = definition;
    this.registersById = new Map(definition.registers.map((register) => [register.id, register]));
    this.kindsByName = new Map(
      definition.registers.flatMap((register) => register.kinds.map((kind) => [kind.kind, { kind, register }] as const)),
    );
    this.checkDefinition();
  }

  /**
   * The definition, checked once: a stage builds only on earlier stages; its
   * kinds cover, require and refuse only kinds of those stages, each covered
   * kind by one kind, and refuse none they count as referencing; each items
   * field chooses a kind that its register, a stage it builds on, or a
   * register of its own scope its items may depend on holds, and shows a
   * text field of that kind; and each kind's examples hold one trap of each
   * other kind next to it.
   */
  private checkDefinition(): void {
    const { definition } = this;
    const seenRegisters = new Map<string, RegisterDefinition>();
    const seenKinds = new Set<string>();
    const seenCodes = new Set<string>();
    for (const register of definition.registers) {
      if (seenRegisters.has(register.id)) throw new Error(`Register ${register.id} is defined twice.`);
      for (const basis of basisOf(register)) {
        const basisRegister = seenRegisters.get(basis);
        if (basisRegister == null || !isStageDefinition(basisRegister)) throw new Error(`Stage ${register.id} builds on ${basis}, which is not a stage defined before it.`);
      }
      const basisKinds = new Map(basisOf(register).flatMap((basis) => seenRegisters.get(basis)!.kinds.map((kind) => [kind.kind, kind] as const)));
      const ownKinds = new Map<string, ItemKindDefinition>(register.kinds.map((kind) => [kind.kind, kind] as const));
      // An items field names a kind held by a register of its own scope.
      const dependable = definition.registers.filter((target) =>
        register.registerKind.dependencies.some(({ registers, scopes }) => scopes.includes(DependencyScope.OwnScope) && this.registersInclude(registers, register, target)),
      );
      const choosable = [register.id, ...basisOf(register), ...dependable.map(({ id }) => id)];
      const coveredBy = new Map<string, string>();
      for (const kind of register.kinds) {
        if (seenKinds.has(kind.kind)) throw new Error(`Item kind ${kind.kind} is defined twice.`);
        for (const field of itemsFields(kind.fields)) {
          const chosen = this.kindsByName.get(field.of);
          if (chosen == null || !choosable.includes(chosen.register.id)) {
            throw new Error(`${kind.kind}.${field.name} chooses ${field.of}, which neither register ${register.id}, a stage it builds on, nor a register its items may depend on in its own scope holds.`);
          }
          if (!chosen.kind.fields.some(({ name, type }) => name === field.shows && type === "text")) {
            throw new Error(`${kind.kind}.${field.name} shows ${field.shows}, which is not a text field of ${field.of}.`);
          }
        }
        for (const single of kind.dependsOnSingle ?? []) {
          if (ownKinds.get(single)?.single !== true) throw new Error(`${kind.kind} depends on ${single}, which is not a single kind of register ${register.id}.`);
        }
        if (seenCodes.has(kind.code)) throw new Error(`Item code ${kind.code} is defined twice.`);
        seenKinds.add(kind.kind);
        seenCodes.add(kind.code);
      }
      if (isStageDefinition(register)) {
        for (const kind of register.kinds) {
          for (const covered of kind.covers ?? []) {
            if (!basisKinds.has(covered)) throw new Error(`${kind.kind} covers ${covered}, which no stage ${register.id} builds on holds.`);
            const other = coveredBy.get(covered);
            if (other != null) throw new Error(`${kind.kind} and ${other} both cover ${covered}.`);
            coveredBy.set(covered, kind.kind);
          }
          for (const rule of kind.mustReference ?? []) {
            if (rule.kinds.length === 0) throw new Error(`${kind.kind} has a rule of what it must reference that names no kind.`);
            if (rule.when == null) continue;
            const { field, is } = rule.when;
            const condition = kind.fields.find(({ name }) => name === field);
            if (condition?.type !== "choice" || !condition.options.includes(is)) {
              throw new Error(`${kind.kind} must reference ${rule.kinds.join(", ")} when ${field} is ${is}, which is not an option of a choice field of it.`);
            }
          }
          for (const linked of [...(kind.mustReference ?? []).flatMap(({ kinds }) => kinds), ...(kind.mayNotReference ?? [])]) {
            if (!basisKinds.has(linked)) throw new Error(`${kind.kind} names ${linked} among what it references, which no stage ${register.id} builds on holds.`);
          }
          for (const single of kind.referencesSingle ?? []) {
            if (basisKinds.get(single)?.single !== true) throw new Error(`${kind.kind} references ${single}, which is not a single kind of a stage ${register.id} builds on.`);
          }
          const countedKinds = [...itemsFields(kind.fields).map(({ of }) => of), ...(kind.referencesSingle ?? [])];
          for (const refused of kind.mayNotReference ?? []) {
            if (countedKinds.includes(refused)) throw new Error(`${kind.kind} never references ${refused}, which it counts as referencing.`);
          }
        }
      }
      seenRegisters.set(register.id, register);
    }
    for (const register of definition.registers) {
      const neighbours = neighbourKinds(definition.registers, register);
      for (const { kind } of register.kinds) {
        const examples = definition.examples[kind];
        if (examples == null) throw new Error(`${kind} has no examples.`);
        const trapped = examples.traps.map((trap) => trap.kind).filter((trapKind) => trapKind !== kind);
        const expected = [...neighbours].filter((neighbour) => neighbour !== kind);
        if (trapped.length !== new Set(trapped).size || trapped.length !== expected.length || !expected.every((neighbour) => trapped.includes(neighbour))) {
          throw new Error(`${kind}'s examples hold traps of ${trapped.join(", ") || "no kind"}; they hold one of each of ${expected.join(", ") || "no kind"}.`);
        }
      }
    }
    for (const kind of Object.keys(definition.examples)) {
      if (!seenKinds.has(kind)) throw new Error(`Examples are given for ${kind}, which no register holds.`);
    }
  }

  get registerIds(): string[] {
    return this.definition.registers.map(({ id }) => id);
  }

  get firstRegister(): string {
    return this.definition.registers[0]!.id;
  }

  /**
   * Whether an item of `register` in `scope` may depend on an item at
   * `target`, as the places of its register's register kind say, the one
   * source of both the check of a dependency and the rule that states it.
   * Each scope a place names holds when the target's scope is: `scope`
   * itself for the own scope; the product level of `scope`'s project for
   * the product level; another scope that `scope` may depend on for a scope
   * it may depend on.
   */
  mayDependOn(register: string, scope: ModuleReader, target: DependencyTarget): boolean {
    const own = this.register(register);
    const holds = (placeScope: DependencyScope): boolean => {
      switch (placeScope) {
        case DependencyScope.OwnScope:
          return target.scope === scope;
        case DependencyScope.ProductLevel:
          return target.scope === scope.productLevel;
        case DependencyScope.ScopeItMayDependOn:
          return target.scope !== scope && target.scope !== scope.productLevel && scope.dependsOn(target.scope);
      }
    };
    return own.registerKind.dependencies.some(({ registers, scopes }) => scopes.some(holds) && this.registersInclude(registers, own, target.register));
  }

  /**
   * Whether `target` is among the registers a place names, for an item of
   * `own`, whatever scope holds it: the own register is the same register
   * definition; the own register kind, the same register kind; a stage it
   * builds on, the register definition of that stage.
   */
  private registersInclude(registers: DependableRegisters, own: RegisterDefinition, target: RegisterDefinition): boolean {
    switch (registers) {
      case DependableRegisters.OwnRegister:
        return target === own;
      case DependableRegisters.OwnRegisterKind:
        return target.registerKind === own.registerKind;
      case DependableRegisters.NotStages:
        return !isStageDefinition(target);
      case DependableRegisters.OwnStageOrOneItBuildsOn:
        return target === own || (this.buildsOn(own.id, target.id) && target === this.register(target.id));
    }
  }

  /** Which items an item of a register may depend on, as one clause: what a refused dependency and the published rules say. */
  dependencyLimit(register: string): string {
    const { registerKind } = this.register(register);
    return dependencyLimit(registerKind.name, registerKind.dependencies, {
      [DependencyScope.OwnScope]: "its own scope",
      [DependencyScope.ProductLevel]: "the product level",
      [DependencyScope.ScopeItMayDependOn]: this.definition.scopeItMayDependOnWords ?? SCOPE_IT_MAY_DEPEND_ON_WORDS,
    });
  }

  /** The published rules every kind of a register holds after its own. */
  sharedRules(register: string): readonly string[] {
    return [
      "An item states only what answers its kind's question.",
      "Two items of the same kind never give the same answer to its question, wholly or in part.",
      "An item serves each item it references: if the item were removed, each item it references would be less delivered.",
      "An item names no way of building the product, unless its kind's question asks for limits set from outside the product, or an item it references, directly or through other items, names that way.",
      `A reference links an item to an item of a stage its own stage builds on, and a dependency links it to an item it relies on: ${this.dependencyLimit(register)}.`,
      `${capitalized(SELF_DEPENDENCY_LIMIT)}.`,
      "An item is signed as it is shown. Write each item so that it can be judged on its own.",
    ];
  }

  /** A kind's published rules: its question, its own rules, the rules every kind of its register shares, and its examples. */
  publishedRules(kind: string): PublishedRules {
    const definition = this.kind(kind);
    return { question: definition.question, rules: definition.rules, shared: this.sharedRules(this.registerOfKind(kind)), examples: this.definition.examples[kind]! };
  }

  isRegister(id: unknown): id is string {
    return typeof id === "string" && this.registersById.has(id);
  }

  register(id: string): RegisterDefinition {
    const register = this.registersById.get(id);
    if (register == null) throw new Error(`No register ${id}.`);
    return register;
  }

  /**
   * Whether a register, as `stored` holds it, is stored as a stage: it is,
   * exactly while the register is a stage, since every register is stored
   * as its register kind holds it.
   */
  storedAsStage<Stored, StoredStage extends Stored>(register: string, stored: Stored | StoredStage): stored is StoredStage {
    return this.isStage(register);
  }

  /** Whether a register is a stage. */
  isStage(id: string): boolean {
    const register = this.registersById.get(id);
    return register != null && isStageDefinition(register);
  }

  /** A register as a stage; null for a register of another register kind. */
  asStage(id: string): StageDefinition | null {
    const register = this.register(id);
    return isStageDefinition(register) ? register : null;
  }

  kind(name: string): ItemKindDefinition {
    const entry = this.kindsByName.get(name);
    if (entry == null) throw new Error(`No item kind ${name}.`);
    return entry.kind;
  }

  /** A kind as a stage holds it, with what it covers and references there; null for a kind of a register that is not a stage. */
  stageKind(name: string): StageItemKindDefinition | null {
    return this.asStage(this.registerOfKind(name))?.kinds.find(({ kind }) => kind === name) ?? null;
  }

  /**
   * The code of one of a register's items: its kind's code alone for a kind
   * of a single item, otherwise numbered among the register's items of its
   * kind.
   */
  codeOf(item: { kind: string }, registerItems: readonly { kind: string }[]): string {
    const sameKind = registerItems.filter(({ kind }) => kind === item.kind);
    return this.codeAt(item.kind, sameKind.indexOf(item) + 1, sameKind.length);
  }

  /** The code of every one of a register's items, by id, as `codeOf` gives it, in one pass over them. */
  codesOf(registerItems: readonly { id: string; kind: string }[]): Map<string, string> {
    const counts = new Map<string, number>();
    for (const { kind } of registerItems) counts.set(kind, (counts.get(kind) ?? 0) + 1);
    const places = new Map<string, number>();
    return new Map(
      registerItems.map(({ id, kind }) => {
        const place = (places.get(kind) ?? 0) + 1;
        places.set(kind, place);
        return [id, this.codeAt(kind, place, counts.get(kind)!)];
      }),
    );
  }

  /** The code of the item at `place` among `count` items of a kind in a register, counting from 1. */
  private codeAt(kind: string, place: number, count: number): string {
    const definition = this.kind(kind);
    return definition.single ? definition.code : formatCode(definition.code, place, count);
  }

  /** The words shown in front of a kind's display: the prefix of the first of its fields that has one. */
  prefixOf(name: string): string | null {
    for (const field of this.kind(name).fields) {
      if (field.type === "text" && field.prefix != null) return field.prefix;
    }
    return null;
  }

  isKind(name: unknown): name is string {
    return typeof name === "string" && this.kindsByName.has(name);
  }

  registerOfKind(name: string): string {
    const entry = this.kindsByName.get(name);
    if (entry == null) throw new Error(`No item kind ${name}.`);
    return entry.register.id;
  }

  /** The stages a stage builds on, directly or through other stages. */
  upstreamStages(stage: StageDefinition): readonly string[] {
    const cached = this.upstreamCache.get(stage.id);
    if (cached != null) return cached;
    const found = new Set<string>();
    const visit = (basis: StageDefinition) => {
      for (const id of basis.buildsOn) {
        if (found.has(id)) continue;
        found.add(id);
        visit(this.asStage(id)!);
      }
    };
    visit(stage);
    const ordered = this.registerIds.filter((id) => found.has(id));
    this.upstreamCache.set(stage.id, ordered);
    return ordered;
  }

  /** Whether register `later` is a stage that builds on `earlier`, directly or through other stages. */
  buildsOn(later: string, earlier: string): boolean {
    const stage = this.asStage(later);
    return stage != null && this.upstreamStages(stage).includes(earlier);
  }

  /** The stages that build on a register directly. */
  stagesBuildingOn(id: string): string[] {
    return this.definition.registers.filter((register) => basisOf(register).includes(id)).map((register) => register.id);
  }

  /** The kind of a stage whose items give the coverage of items of `covered`, if the stage asks for that coverage. */
  coveringKind(stage: StageDefinition, covered: string): string | null {
    return stage.kinds.find((kind) => kind.covers?.includes(covered) === true)?.kind ?? null;
  }

  /** The stages that build on the kind's register directly and cover the kind, with the kind's coverage asked there. */
  coveringStages(kind: string): string[] {
    return this.stagesBuildingOn(this.registerOfKind(kind)).filter((stage) => this.coveringKind(this.asStage(stage)!, kind) != null);
  }

  /** The kinds whose items an item of `kind` chooses through an items field, at any depth, rather than its links. */
  chosenKinds(kind: string): string[] {
    return [...new Set(itemsFields(this.kind(kind).fields).map((field) => field.of))];
  }

  /** The items an item's items fields choose, at any depth, of the kinds `registers` hold. */
  private chosenIn(kind: string, content: ItemContent, registers: readonly string[]): string[] {
    return placedFields(this.kind(kind).fields, content).flatMap(({ field, value }) =>
      field.type === "items" && registers.includes(this.registerOfKind(field.of)) ? chosenItems(value) : [],
    );
  }

  /** The stages an item of a kind references items of: those its register builds on directly, if it is a stage. */
  basisOfKind(kind: string): readonly string[] {
    return basisOf(this.register(this.registerOfKind(kind)));
  }

  /** The items of a basis stage an item's items fields choose, which it counts as referencing. */
  chosenReferences(kind: string, content: ItemContent): string[] {
    return [...new Set(this.chosenIn(kind, content, this.basisOfKind(kind)))];
  }

  /** The items an item of `kind` in `scope` counts as depending on because its items fields choose them: those of the registers of `scope` it may depend on, its own register included. */
  chosenDependencies(kind: string, content: ItemContent, scope: ModuleReader): string[] {
    return [...new Set(this.chosenIn(kind, content, this.dependableRegisters(this.registerOfKind(kind), scope)))];
  }

  /** The registers of `scope` whose items an item of `register` in `scope` may depend on, `register` included, as the register kind of `register` says. */
  dependableRegisters(register: string, scope: ModuleReader): string[] {
    return this.definition.registers.filter((target) => this.mayDependOn(register, scope, { register: target, scope })).map(({ id }) => id);
  }

  /** How the page names a register where it shows an item of it, held by the module `moduleName` names, or by the product level or the only module for null. */
  registerLabelIn(register: string, moduleName: string | null): string {
    const { label, namedByModule } = this.register(register);
    return namedByModule === true && moduleName != null ? `${moduleName}'s ${label.charAt(0).toLowerCase()}${label.slice(1)}` : label;
  }

  /**
   * How the page names a register by its place, away from it: the module
   * `moduleName` names, then the register's label, " · " between them; the
   * label alone for null, and the id for a register this workflow does not
   * have. `registerLabelIn` words a label for one of the register's items
   * instead, in the module's name only where the register asks for it.
   */
  registerPlaceLabel(register: string, moduleName: string | null): string {
    const label = this.isRegister(register) ? this.register(register).label : register;
    return moduleName == null ? label : `${moduleName} · ${label}`;
  }

  /** Whether an item's text may hold marked mentions of items of a kind. */
  mentionableInItemText(kind: string): boolean {
    return this.kind(kind).mentionableInItemText === true;
  }

  /** The name an item is shown by, where its kind gives its items names; null where it does not. */
  nameOf(kind: string, parts: ShownParts): string | null {
    return this.kind(kind).names?.shownBy(parts) ?? null;
  }

  /** An item's name in each form a marked mention may show it in, where its kind gives them; null where it does not. */
  nameFormsOf(kind: string, parts: ShownParts): NameForms | null {
    return this.kind(kind).names?.forms?.(parts) ?? null;
  }

  /** The names an item is found by for a marked mention, where its kind gives its items names. */
  foundNamesOf(kind: string, parts: ShownParts): string[] {
    const names = this.kind(kind).names;
    return names == null ? [] : [...new Set(names.foundBy(parts).filter((name) => name !== ""))];
  }

  /** The items an item's text marks as mentioned, in any of its text fields that are not plain, at any depth, each once. */
  mentionedItems(kind: string, content: ItemContent): readonly string[] {
    const cached = this.mentionsCache.get(content);
    if (cached != null) return cached;
    const mentioned = [
      ...new Set(
        placedFields(this.kind(kind).fields, content).flatMap(({ field, value }) => (field.type === "text" && field.plain !== true ? mentionsIn(textValue(value)).map(({ itemId }) => itemId) : [])),
      ),
    ];
    this.mentionsCache.set(content, mentioned);
    return mentioned;
  }

  /** The kinds of a basis stage's items that a stage covers, as its kinds cover them. */
  coveredKinds(stage: StageDefinition, basis: string): string[] {
    const held = new Set(this.register(basis).kinds.map(({ kind }) => kind));
    return stage.kinds.flatMap((kind) => (kind.covers ?? []).filter((covered) => held.has(covered)));
  }
}
