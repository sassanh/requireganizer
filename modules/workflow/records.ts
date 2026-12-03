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

/** What an item states and links to: everything a signature on it covers. */
export interface ItemVersion {
  content: ItemContent;
  references: readonly string[];
  dependencies: readonly string[];
}

/** The hash of an item version, as a basis or a signature records it. */
export function revisionOf(version: ItemVersion): string {
  return fingerprint({
    content: version.content,
    references: version.references,
    dependencies: version.dependencies,
  });
}

/** How many hex characters an item's fingerprint has: 64 bits, so that two items of a project all but never share one. */
const ITEM_FINGERPRINT_LENGTH = 16;

const ITEM_FINGERPRINT_PATTERN = new RegExp(`^[0-9a-f]{${ITEM_FINGERPRINT_LENGTH}}$`);

/** An item that is there, as its fingerprint takes it: its scope, by the id its project gives it, or null while the project lists no scopes and has one alone; its code; and its version. */
export interface FingerprintedPlace {
  scopeId: string | null;
  code: string;
  version: ItemVersion;
}

/**
 * The fingerprint agents name an item by: the hash of its id, its scope, its
 * code and its revision. It names the item only while the item is exactly as
 * it was read, in the same place, saying the same.
 */
export function itemFingerprint(id: string, place: FingerprintedPlace): string {
  return fingerprint({ scope: place.scopeId, id, code: place.code, revision: revisionOf(place.version) }).slice(0, ITEM_FINGERPRINT_LENGTH);
}

/** The fingerprint agents name an item that is gone by: its removed revision, by its id alone. */
export function goneItemFingerprint(id: string): string {
  return removedRevision(id).slice(0, ITEM_FINGERPRINT_LENGTH);
}

/** Whether a text has the shape of an item's fingerprint, whether or not an item goes by it. */
export function isItemFingerprint(text: string): boolean {
  return ITEM_FINGERPRINT_PATTERN.test(text);
}

/** Who gave a signature or wrote a message. */
export type Signer = { kind: "person" } | { kind: "model"; model: string };

export const SPEC_OWNER: Signer = { kind: "person" };

/** What a signature given in a set rests on: the proposal, by the id of the reply that gave it, and the agent that made it, by its name. */
export interface SetBasis {
  proposal: string;
  agent: string;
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
  basis: Readonly<Record<string, string>>;
}

/** A signature on the removal of an item, given for the version removed. */
export interface RemovalSignature extends SignatureRecord {
  version: ItemVersion;
}

/** A proposed removal, signed or not. */
export interface Removal {
  signature: RemovalSignature | null;
}

/** A signature on a coverage: the covered item and the items referencing it, as shown. */
export interface CoverageSignature extends SignatureRecord {
  item: { id: string; version: ItemVersion };
  referencing: { id: string; version: ItemVersion }[];
}

/** A signature on an impact: the item's version as taken in before, and as it is now or null once removed. */
export interface ImpactSignature extends SignatureRecord {
  before: ItemVersion;
  after: ItemVersion | null;
}

/** The revision an impact's signature covers for a removed item. */
export function removedRevision(itemId: string): string {
  return fingerprint({ removed: itemId });
}

/** The revision a removal's signature covers. */
export function removalRevision(version: ItemVersion): string {
  return fingerprint({ removal: revisionOf(version) });
}

export function signerLabel(signer: Signer): string {
  return signer.kind === "person" ? "the spec owner" : signer.model;
}
