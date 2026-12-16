import { fingerprint } from "./hash";

/**
 * A field's value: text for a text or choice field, yes or no for a flag,
 * texts for a texts field, item ids for an items field, a record for a
 * record field, records for a records field, or null for none.
 */
export type FieldValue = string | boolean | readonly string[] | RecordContent | readonly RecordContent[] | null;

/** A record's content: its fields by name. */
export interface RecordContent {
  readonly [field: string]: FieldValue;
}

/** An item's content: its kind's fields by name. */
export type ItemContent = RecordContent;

function isRecordContent(value: FieldValue | undefined): value is RecordContent {
  return value != null && typeof value === "object" && !Array.isArray(value);
}

/** The item ids an items field's value chooses, or the texts of a texts field. */
export function chosenItems(value: FieldValue | undefined): readonly string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

/** The texts a texts field holds. */
export const textsValue = chosenItems;

/** A text or choice field's value, or "" when it has none. */
export function textValue(value: FieldValue | undefined): string {
  return typeof value === "string" ? value : "";
}

/** A flag's value: false when it has none. */
export function flagValue(value: FieldValue | undefined): boolean {
  return value === true;
}

/** A record field's record, or null when it has none. */
export function recordValue(value: FieldValue | undefined): RecordContent | null {
  return isRecordContent(value) ? value : null;
}

/** A records field's records. */
export function recordsValue(value: FieldValue | undefined): readonly RecordContent[] {
  return Array.isArray(value) ? value.filter((entry): entry is RecordContent => isRecordContent(entry as FieldValue)) : [];
}

/** Whether a value is one a field can hold in any shape, as a stored item's content is first checked. */
export function isFieldValue(value: unknown): value is FieldValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (Array.isArray(value)) return value.every((entry) => typeof entry === "string") || value.every((entry) => isFieldValue(entry) && isRecordContent(entry as FieldValue));
  return typeof value === "object" && Object.values(value as Record<string, unknown>).every(isFieldValue);
}

/** What a signature on an item covers: the scope holding it, by the id its project gives it, or null for a scope of no project; what it states; what it links to; and whether it is removed. */
export interface ItemVersion {
  scope: string | null;
  content: ItemContent;
  references: readonly string[];
  dependencies: readonly string[];
  removed: boolean;
}

/** The version of each item an item references or depends on, by id, that it rests on. */
export type Basis = Readonly<Record<string, ItemVersion>>;

/** Each version's revision once worked out: a stored version is the same object for as long as it is unchanged. */
const revisions = new WeakMap<ItemVersion, string>();

/** The hash of an item version, as a signature records it and a basis is compared by. */
export function revisionOf(version: ItemVersion): string {
  const known = revisions.get(version);
  if (known != null) return known;
  const revision = fingerprint({
    scope: version.scope,
    content: version.content,
    references: version.references,
    dependencies: version.dependencies,
    removed: version.removed,
  });
  revisions.set(version, revision);
  return revision;
}

/** How many hex characters an item's fingerprint has: 64 bits, so that two items of a project all but never share one. */
const ITEM_FINGERPRINT_LENGTH = 16;

const ITEM_FINGERPRINT_PATTERN = new RegExp(`^[0-9a-f]{${ITEM_FINGERPRINT_LENGTH}}$`);

/**
 * The fingerprint agents name an item by: the hash of its id, its code,
 * null once it has left its register, and its revision. It names the item
 * only while the item is exactly as it was read, at the same code, saying the
 * same in the same scope.
 */
export function itemFingerprint(id: string, code: string | null, version: ItemVersion): string {
  return fingerprint({ id, code, revision: revisionOf(version) }).slice(0, ITEM_FINGERPRINT_LENGTH);
}

/** Whether a text has the shape of an item's fingerprint, whether or not an item goes by it. */
export function isItemFingerprint(text: string): boolean {
  return ITEM_FINGERPRINT_PATTERN.test(text);
}

/** Who gave a signature or wrote a message. */
export type Signer = { kind: "person" } | { kind: "model"; model: string };

export const SPEC_OWNER: Signer = { kind: "person" };

/** What a signature given in a set rests on: the proposal, by the id of the reply that gave it, and the agent that made it, by the id another module gives it. */
export interface SetBasis {
  proposal: string;
  agentId: string;
}

/** What every signature records: who gave it, when, the hash of what it covers, and for one given in a set, what that set rests on. */
export interface SignatureRecord {
  signer: Signer;
  /** Null in an export made without signature times. */
  at: string | null;
  covers: string;
  set?: SetBasis;
}

/** A signature on an item: the version shown, and the versions of what it links to that it rests on. */
export interface ItemSignature extends SignatureRecord {
  version: ItemVersion;
  basis: Basis;
}

/** A signature on a coverage: the covered item and the items referencing it, as shown. */
export interface CoverageSignature extends SignatureRecord {
  item: { id: string; version: ItemVersion };
  referencing: { id: string; version: ItemVersion }[];
}

/** A signature on an impact: the item's version as the stage took it in before, and as it was when signed. */
export interface ImpactSignature extends SignatureRecord {
  before: ItemVersion;
  after: ItemVersion;
}

/** A signature as an item's history marks it on the version it covered: who gave it and when, null when the time is not kept. */
export interface SignatureMark {
  signer: Signer;
  at: string | null;
}

/**
 * One version an item had, as its history keeps it: the version, when it
 * was made, null when that is not known or not kept, and each signature
 * given to it, oldest first.
 */
export interface KeptVersion {
  version: ItemVersion;
  at: string | null;
  signatures: readonly SignatureMark[];
}

/** What an item keeps of its past: when it was added, null when that is not known or not kept, and each version it had, oldest first, the last its current one; none when nothing is kept. */
export interface ItemHistory {
  addedAt: string | null;
  versions: readonly KeptVersion[];
}

export function signerLabel(signer: Signer): string {
  return signer.kind === "person" ? "the spec owner" : signer.model;
}
