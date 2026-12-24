import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";

import { isRecord, parseJson } from "lib/json";
import { type CoverageSignature, imagesIn, type ImpactSignature, type ItemVersion, type Thread } from "workflow";

import { serializeCompact } from "./canonicalJson";
import { parseModuleEntry, parseProject } from "./parseProject";
import {
  PROJECT_SCHEMA_VERSION,
  type ModuleContent,
  type ModuleState,
  type ProjectState,
  type RegisterContent,
  type StageContent,
  type StoredItem,
} from "./projectState";

/** The SHA-256 of a piece's bytes, in hex: what names it. */
export type Address = string;

/**
 * Where a piece sits in a state: the project without the product level and
 * its modules, the product level or a module without its registers and
 * threads, a register without its items, an item, a thread, an item
 * version, or an image. A version is held once however many signatures,
 * bases, intakes, coverages and impacts hold it: an item's or a register's
 * piece names it by its address in its place. An image is its bytes in
 * base64, named by its address in the texts of a thread's messages; it is
 * kept with the states that name it but is no part of them, so a state is
 * whole without it, and it is read only when it is shown.
 */
export type PieceLevel = "project" | "product level" | "module" | "register" | "item" | "thread" | "version" | "image";

export interface Piece {
  bytes: string;
  level: PieceLevel;
  /** The pieces this one names, with their levels. */
  children: readonly (readonly [Address, PieceLevel])[];
}

/** A piece as a store holds it: its bytes, or null while storage holds them for it. */
interface HeldPiece extends Omit<Piece, "bytes"> {
  bytes: string | null;
}

/** Reads a stored piece's bytes before it returns; null when storage does not hold it. */
export type ReadStoredPiece = (address: Address) => string | null;

export function addressOfBytes(bytes: string): Address {
  return bytesToHex(sha256(utf8ToBytes(bytes)));
}

export function isAddress(value: unknown): value is Address {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

function textsOf(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

/** The pieces a piece names, read from its bytes. */
export function childrenOf(level: PieceLevel, bytes: string): (readonly [Address, PieceLevel])[] {
  if (level === "version" || level === "image") return [];
  const node = parseJson(bytes, "A stored piece");
  if (!isRecord(node)) return [];
  switch (level) {
    case "thread":
      return imageChildren(Array.isArray(node.messages) ? textsOf(node.messages.map((message: unknown) => (isRecord(message) ? message.text : null))) : []);
    case "item":
      return versionChildren(found((version) => withItemVersions(node, version)));
    case "project":
      return [
        ...(typeof node.productLevel === "string" ? [[node.productLevel, "product level"] as const] : []),
        ...textsOf(node.modules).map((address) => [address, "module"] as const),
      ];
    case "register":
      return [...textsOf(node.items).map((address) => [address, "item"] as const), ...versionChildren(found((version) => withRegisterVersions(node, version)))];
    case "product level":
    case "module":
      return contentChildren(node.content);
  }
}

/** The import in place of the project a state's own piece names, read from its bytes; undefined for one before any. */
export function importIdOf(bytes: string): string | undefined {
  const node = parseJson(bytes, "A stored piece");
  return isRecord(node) && typeof node.importId === "string" ? node.importId : undefined;
}

/** Each address a piece names a version by, once, as its children. */
function versionChildren(addresses: Iterable<unknown>): (readonly [Address, PieceLevel])[] {
  return [...new Set([...addresses].filter(isAddress))].map((address) => [address, "version"] as const);
}

/** Each image the texts of a thread's messages name, once, as its piece's children. */
function imageChildren(texts: readonly string[]): (readonly [Address, PieceLevel])[] {
  return [...new Set(texts.flatMap((text) => imagesIn(text).map(({ address }) => address)))].filter(isAddress).map((address) => [address, "image"] as const);
}

/** Each value `walk` hands the function it is given. */
function found(walk: (version: MapVersion) => unknown): unknown[] {
  const values: unknown[] = [];
  walk((value) => {
    values.push(value);
    return value;
  });
  return values;
}

/** Each value an item or a register holds a version in, as `version` makes it, with the rest as it is: a stored piece's addresses, or a held item's versions. */
type MapVersion = (value: unknown) => unknown;

const mapValues = (value: unknown, map: (entry: unknown) => unknown): unknown =>
  isRecord(value) ? Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, map(entry)])) : value;

/** An item with each version it holds, in its basis, its signature and its history, made by `version`. */
function withItemVersions(item: Record<string, unknown>, version: MapVersion): Record<string, unknown> {
  const signature = item.signature;
  return {
    ...item,
    basis: mapValues(item.basis, version),
    signature: isRecord(signature) ? { ...signature, version: version(signature.version), basis: mapValues(signature.basis, version) } : signature,
    history: Array.isArray(item.history) ? item.history.map((kept: unknown) => (isRecord(kept) ? { ...kept, version: version(kept.version) } : kept)) : item.history,
  };
}

/** A register with each version its stage holds, in its intake, coverages and impacts, made by `version`; a register of no stage as it is. */
function withRegisterVersions(register: Record<string, unknown>, version: MapVersion): Record<string, unknown> {
  if (!("intake" in register)) return register;
  const linked = (entry: unknown): unknown => (isRecord(entry) ? { ...entry, version: version(entry.version) } : entry);
  return {
    ...register,
    intake: mapValues(register.intake, version),
    coverages: mapValues(register.coverages, (coverage) =>
      isRecord(coverage) ? { ...coverage, item: linked(coverage.item), referencing: Array.isArray(coverage.referencing) ? coverage.referencing.map(linked) : coverage.referencing } : coverage,
    ),
    impacts: mapValues(register.impacts, (impact) => (isRecord(impact) ? { ...impact, before: version(impact.before), after: version(impact.after) } : impact)),
  };
}

/** The pieces a content's piece names: its registers and its threads. */
function contentChildren(value: unknown): (readonly [Address, PieceLevel])[] {
  const content = isRecord(value) ? value : {};
  const registers = isRecord(content.registers) ? textsOf(Object.values(content.registers)) : [];
  return [
    ...registers.map((address) => [address, "register"] as const),
    ...textsOf(content.threads).map((address) => [address, "thread"] as const),
  ];
}

/** The product level or a module of a state as its pieces name it: the addresses of its piece, its registers and its threads. */
export interface ContentPieces {
  address: Address;
  registers: Record<string, Address>;
  threads: Address[];
}

/** A module of a state as its pieces name it: its identity, and the addresses of its pieces. */
export interface ModulePieces extends ContentPieces {
  id: string;
  name: string;
  archived: { at: string | null } | null;
}

/** The contents of the product level and of modules a piece store keeps by address at most, for the states put together one after another. */
const KEPT_SCOPE_CONTENTS = 64;

/** The product level's content, or a module, as its piece holds it: a module's piece holds its id, name and whether it is archived besides its content. */
type ScopePiece = { level: "product level"; content: ModuleContent } | ({ level: "module" } & ModuleState);

/** A piece's level and what it holds besides its content, as compact canonical JSON: what tells apart two pieces of one content. */
function identityOf({ content: _content, ...identity }: ScopePiece): string {
  return serializeCompact(identity);
}

/** Whether two values JSON holds are equal, read as JSON: objects by their entries whatever their order, arrays by their elements in order. */
function sameJson(first: unknown, second: unknown): boolean {
  if (first === second) return true;
  if (typeof first !== "object" || typeof second !== "object" || first === null || second === null) return false;
  if (Array.isArray(first)) {
    return Array.isArray(second) && first.length === second.length && first.every((entry, index) => sameJson(entry, second[index]));
  }
  if (Array.isArray(second)) return false;
  const firstEntries = Object.entries(first).filter(([, value]) => value !== undefined);
  const secondRecord = second as Record<string, unknown>;
  return (
    firstEntries.length === Object.values(second).filter((value) => value !== undefined).length &&
    firstEntries.every(([key, value]) => Object.hasOwn(secondRecord, key) && sameJson(value, secondRecord[key]))
  );
}

/**
 * The pieces of the states a session keeps, by address. A state's address
 * is its project piece's. Equal values make equal pieces, so a state shares
 * every piece it did not change with the states before it.
 *
 * Subtrees are recognised by object: store snapshots share every object
 * that did not change, so an unchanged item, thread, register or module costs a
 * lookup, never a new hash.
 *
 * With `readStored`, a piece storage holds is held without its bytes, which
 * are read from storage each time they are needed; only a piece storage does
 * not hold yet keeps its bytes, until `stored` says storage has it.
 */
export class PieceStore {
  private readonly pieces = new Map<Address, HeldPiece>();
  private readonly readStored: ReadStoredPiece | null;
  private readonly addresses = new WeakMap<object, Address>();
  /**
   * The item or thread each leaf piece was hashed from or read as, while it
   * lives, such as one a live store still holds: a read of the piece takes
   * it rather than reading the piece's bytes back from storage and hashing
   * them again. Its bytes are its compact JSON, with its versions' addresses
   * in their place, so it is that piece.
   */
  private readonly leaves = new Map<Address, WeakRef<object>>();
  /** Each version read from its piece, by address, while it lives: one object however many items and registers hold it. */
  private readonly versions = new Map<Address, WeakRef<ItemVersion>>();
  /** The piece of the product level or a module by its content: its address, and its identity as `identityOf` gives it. */
  private readonly scopes = new WeakMap<ModuleContent, { identity: string; address: Address }>();
  /**
   * The contents of the product level and of modules last read or held, by
   * their piece's address, so a state put together reads only the contents
   * it does not share with them; the oldest give way.
   */
  private readonly scopeContents = new Map<Address, ModuleContent>();

  constructor(readStored: ReadStoredPiece | null = null) {
    this.readStored = readStored;
  }

  /** The held piece at an address, its bytes read from storage when it holds them; throws when storage lost them. */
  get(address: Address): Piece | undefined {
    const piece = this.pieces.get(address);
    return piece == null ? undefined : { ...piece, bytes: this.bytesOf(address, piece) };
  }

  /** The pieces a held piece names, with their levels, without reading its bytes; undefined when it is not held. */
  childrenAt(address: Address): readonly (readonly [Address, PieceLevel])[] | undefined {
    return this.pieces.get(address)?.children;
  }

  /** Storage holds these pieces now: an image is let go of, and with `readStored` the other pieces' bytes are read from storage from now on, rather than held. */
  stored(addresses: Iterable<Address>): void {
    for (const address of addresses) {
      const piece = this.pieces.get(address);
      if (piece?.level === "image") this.pieces.delete(address);
      else if (piece != null && this.readStored != null) piece.bytes = null;
    }
  }

  /** Hold an image, by its base64 text, until storage has it, and return its address. */
  holdImage(bytes: string): Address {
    return this.holdBytes("image", bytes, []);
  }

  /** Let go of a held image no state came to name. */
  dropImage(address: Address): void {
    if (this.pieces.get(address)?.level === "image") this.pieces.delete(address);
  }

  /** A held piece's bytes, read from storage when it holds them, checked to be the ones its address names; throws when they are not. */
  private bytesOf(address: Address, piece: HeldPiece): string {
    if (piece.bytes != null) return piece.bytes;
    const bytes = this.readStored?.(address) ?? null;
    if (bytes == null) throw new Error(`The piece ${address} is missing.`);
    if (addressOfBytes(bytes) !== address) throw new Error(`The piece ${address} is damaged.`);
    return bytes;
  }

  has(address: Address): boolean {
    return this.pieces.has(address);
  }

  /** Hold every piece of a state, and return its address. */
  addressOf(state: ProjectState): Address {
    const productLevel = this.scopeAddress({ level: "product level", content: state.productLevel });
    const modules = state.modules.map((module) => this.moduleAddressOf(module));
    return this.hold(
      "project",
      { schemaVersion: PROJECT_SCHEMA_VERSION, ...(state.importId == null ? {} : { importId: state.importId }), modulesEnabled: state.modulesEnabled, productLevel, modules },
      [[productLevel, "product level"] as const, ...modules.map((address) => [address, "module"] as const)],
    );
  }

  /**
   * Hold a piece read from storage. False, holding nothing, when its bytes
   * are not the ones its address names.
   */
  adopt(address: Address, bytes: string, level: PieceLevel): boolean {
    if (this.pieces.has(address)) return true;
    if (addressOfBytes(bytes) !== address) return false;
    this.pieces.set(address, { bytes: this.readStored == null ? bytes : null, level, children: childrenOf(level, bytes) });
    return true;
  }

  /**
   * Hold every piece of the state at an address that storage holds, reading
   * each once and checking each is the piece its address names, with its
   * bytes, so the state is put together without reading or checking them
   * again; `stored` lets them go after. Throws when one is missing or
   * damaged; needs `readStored`.
   */
  adoptStored(address: Address): void {
    const pending: (readonly [Address, PieceLevel])[] = [[address, "project"]];
    while (pending.length > 0) {
      const [pieceAddress, level] = pending.pop()!;
      if (!this.pieces.has(pieceAddress)) {
        const bytes = this.readStored?.(pieceAddress) ?? null;
        if (bytes == null || addressOfBytes(bytes) !== pieceAddress) {
          throw new Error(`The project's stored data is missing or damaged: piece ${pieceAddress}.`);
        }
        this.pieces.set(pieceAddress, { bytes, level, children: childrenOf(level, bytes) });
      }
      pending.push(...this.pieces.get(pieceAddress)!.children.filter(([, childLevel]) => childLevel !== "image"));
    }
  }

  /** Every held piece the given states consist of, and every image they name, held or not. */
  reachable(roots: Iterable<Address>): Set<Address> {
    return this.walk(roots).reached;
  }

  /** The held pieces the given states consist of, and the held images they name, each with its bytes, but for those `stored` already, to be written to storage. */
  unstored(roots: Iterable<Address>, stored: ReadonlySet<Address> = new Set()): (readonly [Address, string])[] {
    return [...this.reachable(roots)].flatMap((address) => {
      const piece = stored.has(address) ? undefined : this.get(address);
      return piece == null ? [] : [[address, piece.bytes] as const];
    });
  }

  /** Whether every piece of the state at an address is held, so it can be put together. */
  holdsWhole(address: Address): boolean {
    return this.walk([address]).whole;
  }

  /** The held pieces the given states consist of, with every image they name, and whether none of their pieces is missing. */
  private walk(roots: Iterable<Address>): { reached: Set<Address>; whole: boolean } {
    const reached = new Set<Address>();
    const pending = [...roots];
    let whole = true;
    while (pending.length > 0) {
      const address = pending.pop()!;
      if (reached.has(address)) continue;
      const piece = this.pieces.get(address);
      if (piece == null) {
        whole = false;
        continue;
      }
      reached.add(address);
      for (const [child, level] of piece.children) {
        if (level === "image") reached.add(child);
        else pending.push(child);
      }
    }
    return { reached, whole };
  }

  /**
   * Let go of every piece but those given and the held pieces they consist
   * of. A piece recognised by its object was held with all its own pieces,
   * and so it stays: while it is held, the object needs no hashing again.
   */
  retainOnly(kept: ReadonlySet<Address>): void {
    const { reached } = this.walk(kept);
    for (const address of [...this.pieces.keys()]) {
      if (!reached.has(address)) this.pieces.delete(address);
    }
    for (const [address, leaf] of [...this.leaves]) {
      if (!this.pieces.has(address) || leaf.deref() == null) this.leaves.delete(address);
    }
    for (const [address, version] of [...this.versions]) {
      if (!this.pieces.has(address) || version.deref() == null) this.versions.delete(address);
    }
  }

  /** The held piece at an address, read; throws when it is not held. */
  private read(address: Address): Record<string, unknown> {
    const piece = this.pieces.get(address);
    if (piece == null) throw new Error(`The piece ${address} is missing.`);
    return parseJson(this.bytesOf(address, piece), "A stored piece") as Record<string, unknown>;
  }

  /**
   * The modules of the state at an address, in its order, each with the
   * addresses of its pieces, read without putting any module together.
   */
  modulesAt(address: Address): ModulePieces[] {
    return textsOf(this.read(address).modules).map((moduleAddress) => {
      const node = this.read(moduleAddress);
      return {
        id: node.id as string,
        name: node.name as string,
        archived: node.archived as { at: string | null } | null,
        ...this.contentPiecesAt(moduleAddress, node),
      };
    });
  }

  /** The product level of the state at an address, with the addresses of its pieces, read without putting it together. */
  productLevelAt(address: Address): ContentPieces {
    const productLevelAddress = this.read(address).productLevel as Address;
    return this.contentPiecesAt(productLevelAddress, this.read(productLevelAddress));
  }

  /** The addresses of the pieces inside the piece of the product level or of a module, read. */
  private contentPiecesAt(address: Address, node: Record<string, unknown>): ContentPieces {
    const content = node.content as Record<string, unknown>;
    return { address, registers: content.registers as Record<string, Address>, threads: textsOf(content.threads) };
  }

  /** Whether the state at an address has its modules turned on. */
  modulesEnabledAt(address: Address): boolean {
    return this.read(address).modulesEnabled === true;
  }

  /** The import in place of the project the state at an address came from; undefined for one before any. */
  importIdAt(address: Address): string | undefined {
    return this.read(address).importId as string | undefined;
  }

  /** Whether the states at two addresses hold the same, whichever import each came from. */
  sameButImport(first: Address, second: Address): boolean {
    if (first === second) return true;
    const held = (address: Address): string => {
      const { importId: _importId, ...rest } = this.read(address);
      return serializeCompact(rest);
    };
    return held(first) === held(second);
  }

  /** The address of a module's piece, holding its pieces. */
  moduleAddressOf(module: ModuleState): Address {
    return this.scopeAddress({ level: "module", ...module });
  }

  /** Whether a content of the product level or of a module is the one `pieces` names: the same registers and threads, held from then on. */
  namesContent(pieces: ContentPieces, content: ModuleContent): boolean {
    const held = this.contentPieces(content);
    return serializeCompact(held.registers) === serializeCompact(pieces.registers) && held.threads.join(" ") === pieces.threads.join(" ");
  }

  /** The piece of a module or of the product level put together, its content whole, unchecked: only for a piece of a state the parser read. */
  private contentNode(address: Address): Record<string, unknown> {
    const recognised = (pieceAddress: Address, value: object): object => {
      this.addresses.set(value, pieceAddress);
      return value;
    };
    const leaf = (pieceAddress: Address, read: (address: Address) => object): object => {
      const value = recognised(pieceAddress, read(pieceAddress));
      this.holdLeaf(value, pieceAddress);
      return value;
    };
    const item = (itemAddress: Address): object => leaf(itemAddress, (address) => this.readItem(address));
    const thread = (threadAddress: Address): object => leaf(threadAddress, (address) => this.read(address));
    const piece = this.read(address);
    const node = piece.content as Record<string, unknown>;
    const registers = Object.fromEntries(
      Object.entries(node.registers as Record<string, Address>).map(([register, registerAddress]) => {
        const stored = this.readRegister(registerAddress);
        return [register, recognised(registerAddress, { ...stored, items: textsOf(stored.items).map(item) })];
      }),
    );
    return { ...piece, content: { ...node, registers, threads: textsOf(node.threads).map(thread) } };
  }

  /** One module of a held state, put together from its pieces and read by the one project parser. */
  moduleAt(moduleAddress: Address): ModuleState {
    const known = this.scopeContents.get(moduleAddress) ?? null;
    const node = known == null ? this.contentNode(moduleAddress) : this.read(moduleAddress);
    const read = parseModuleEntry(node, known);
    this.recognise({ level: "module", ...read }, moduleAddress);
    return read;
  }

  /** The content of the product level or a module as kept by its piece's address from now on, the newest last, with what else its piece holds. */
  private recognise(piece: ScopePiece, address: Address): void {
    this.scopes.set(piece.content, { identity: identityOf(piece), address });
    this.scopeContents.delete(address);
    this.scopeContents.set(address, piece.content);
    if (this.scopeContents.size > KEPT_SCOPE_CONTENTS) this.scopeContents.delete(this.scopeContents.keys().next().value!);
  }

  /** A thread's piece, read: the thread it was made from while that lives. */
  threadAt(address: Address): Thread {
    return (this.leafAt(address) ?? this.read(address)) as unknown as Thread;
  }

  /** An item's piece, read: the item it was made from while that lives. */
  itemAt(address: Address): StoredItem {
    return (this.leafAt(address) ?? this.readItem(address)) as unknown as StoredItem;
  }

  /** An item's piece, read, with its versions in place of their addresses. */
  private readItem(address: Address): Record<string, unknown> {
    return withItemVersions(this.read(address), this.storedVersion);
  }

  /** A register's piece, read, with its stage's versions in place of their addresses. */
  private readRegister(address: Address): Record<string, unknown> {
    return withRegisterVersions(this.read(address), this.storedVersion);
  }

  /** The version a piece names by its address, read once while it lives; anything else, such as a version a piece held whole, as it is. */
  private readonly storedVersion = (value: unknown): unknown => {
    if (!isAddress(value)) return value;
    const known = this.versions.get(value)?.deref();
    if (known != null) return known;
    const version = this.read(value) as unknown as ItemVersion;
    this.addresses.set(version, value);
    this.versions.set(value, new WeakRef(version));
    return version;
  };

  /** The item or thread a held leaf piece was made from or read as, while it lives; null otherwise. */
  private leafAt(address: Address): object | null {
    const leaf = this.leaves.get(address)?.deref() ?? null;
    return leaf != null && this.pieces.has(address) ? leaf : null;
  }

  /** Take `value` as the leaf piece at `address`, for reads of the piece while it lives. */
  private holdLeaf(value: object, address: Address): void {
    if (this.leaves.get(address)?.deref() !== value) this.leaves.set(address, new WeakRef(value));
  }

  /** A register's piece, read: its content, with the addresses of its items' pieces, in its order, in place of its items. */
  registerAt(address: Address): (Omit<RegisterContent, "items"> | Omit<StageContent, "items">) & { items: Address[] } {
    const node = this.readRegister(address);
    return { ...(node as unknown as Omit<RegisterContent, "items"> | Omit<StageContent, "items">), items: textsOf(node.items) };
  }

  /**
   * The state at an address, put together from its pieces and read by the
   * one project parser. A module it shares with a state read or held before
   * is that state's module content, the same object, so it is neither read
   * nor compared again. Each part is recognised by its address from then on,
   * so a state brought back is not hashed again.
   */
  stateAt(address: Address): ProjectState {
    const project = this.read(address);
    const productLevelAddress = project.productLevel as Address;
    const knownProductLevel = this.scopeContents.get(productLevelAddress) ?? null;
    const productLevel = knownProductLevel == null ? this.contentNode(productLevelAddress).content : knownProductLevel;
    const moduleAddresses = textsOf(project.modules);
    const known = moduleAddresses.map((moduleAddress) => this.scopeContents.get(moduleAddress) ?? null);
    const modules = moduleAddresses.map((moduleAddress, index) => (known[index] == null ? this.contentNode(moduleAddress) : this.read(moduleAddress)));
    const state = parseProject({ ...project, productLevel, modules }, { productLevel: knownProductLevel, modules: known });
    this.recognise({ level: "product level", content: state.productLevel }, productLevelAddress);
    state.modules.forEach((module, index) => this.recognise({ level: "module", ...module }, moduleAddresses[index]!));
    return state;
  }

  /**
   * Recognise a live store's state, `live`, by the state `read` it was made
   * from, put together by `stateAt`: each part of `live` equal to its part in
   * `read` takes that part's address, so the next write of `live` hashes
   * nothing it shares with `read`, and the contents kept by address become
   * the live ones, so `read` is not kept beside them. A part that differs is
   * left to be hashed when written.
   */
  recogniseLive(live: ProjectState, read: ProjectState): void {
    this.recogniseScope({ level: "product level", content: live.productLevel }, { level: "product level", content: read.productLevel });
    const readModules = new Map(read.modules.map((module) => [module.id, module]));
    for (const liveModule of live.modules) {
      const from = readModules.get(liveModule.id);
      if (from != null) this.recogniseScope({ level: "module", ...liveModule }, { level: "module", ...from });
    }
  }

  private recogniseScope(live: ScopePiece, read: ScopePiece): void {
    if (live.content === read.content || this.scopes.has(live.content)) return;
    const known = this.scopes.get(read.content);
    if (known == null || !this.pieces.has(known.address) || identityOf(live) !== known.identity) return;
    const { registers, threads, ...rest } = live.content;
    const { registers: readRegisters, threads: readThreads, ...readRest } = read.content;
    if (!sameJson(rest, readRest) || !sameJson(Object.keys(registers).sort(), Object.keys(readRegisters).sort())) return;
    // Each register is compared by its own fields, each item and thread whole.
    const registerPairs: (readonly [object, object])[] = [];
    const leafPairs: (readonly [object, object])[] = [];
    for (const [register, content] of Object.entries(registers)) {
      const readContent = readRegisters[register]!;
      const { items, ...own } = content;
      const { items: readItems, ...readOwn } = readContent;
      if (!sameJson(own, readOwn) || items.length !== readItems.length) return;
      registerPairs.push([content, readContent]);
      leafPairs.push(...items.map((item, index) => [item, readItems[index]!] as const));
    }
    if (threads.length !== readThreads.length) return;
    leafPairs.push(...threads.map((thread, index) => [thread, readThreads[index]!] as const));
    const addresses: (readonly [object, Address])[] = [];
    for (const [value, readValue, same] of [
      ...registerPairs.map(([value, readValue]) => [value, readValue, true] as const),
      ...leafPairs.map(([value, readValue]) => [value, readValue, sameJson(value, readValue)] as const),
    ]) {
      const address = this.addresses.get(readValue);
      if (!same || address == null || !this.pieces.has(address)) return;
      addresses.push([value, address]);
    }
    for (const [value, address] of addresses) this.addresses.set(value, address);
    for (const [value] of leafPairs) this.holdLeaf(value, this.addresses.get(value)!);
    this.recognise(live, known.address);
  }

  private hold(level: PieceLevel, node: unknown, children: (readonly [Address, PieceLevel])[]): Address {
    return this.holdBytes(level, serializeCompact(node), children);
  }

  private holdBytes(level: PieceLevel, bytes: string, children: (readonly [Address, PieceLevel])[]): Address {
    const address = addressOfBytes(bytes);
    if (!this.pieces.has(address)) this.pieces.set(address, { bytes, level, children });
    return address;
  }

  /** The address of a leaf or of a node whose own pieces `build` holds, looked up by the object it comes from. */
  private cached(source: object, build: () => Address): Address {
    const known = this.addresses.get(source);
    if (known != null && this.pieces.has(known)) return known;
    const address = build();
    this.addresses.set(source, address);
    return address;
  }

  private itemAddress(item: StoredItem): Address {
    const address = this.cached(item, () => {
      const versions: Address[] = [];
      const node = withItemVersions(item as unknown as Record<string, unknown>, this.heldVersion(versions));
      return this.hold("item", node, versionChildren(versions));
    });
    this.holdLeaf(item, address);
    return address;
  }

  private threadAddress(thread: Thread): Address {
    const address = this.cached(thread, () => this.hold("thread", thread, imageChildren(thread.messages.map(({ text }) => text))));
    this.holdLeaf(thread, address);
    return address;
  }

  private registerAddress(register: RegisterContent): Address {
    return this.cached(register, () => {
      const items = register.items.map((item) => this.itemAddress(item));
      const versions: Address[] = [];
      const node = withRegisterVersions({ ...register, items }, this.heldVersion(versions));
      return this.hold("register", node, [...items.map((address) => [address, "item"] as const), ...versionChildren(versions)]);
    });
  }

  /** What puts a version's address in its place, holding its piece, and adds the address to `into`. */
  private heldVersion(into: Address[]): MapVersion {
    return (version) => {
      const address = this.cached(version as ItemVersion, () => this.hold("version", version, []));
      into.push(address);
      return address;
    };
  }

  /** The address of the piece of the product level or a module, holding its pieces: its content, with what else a module's piece holds. */
  private scopeAddress(piece: ScopePiece): Address {
    const known = this.scopes.get(piece.content);
    if (known != null && known.identity === identityOf(piece) && this.pieces.has(known.address)) {
      this.recognise(piece, known.address);
      return known.address;
    }
    const { level, content, ...identity } = piece;
    const pieces = this.contentPieces(content);
    const address = this.hold(level, { ...identity, content: pieces }, contentChildren(pieces));
    this.recognise(piece, address);
    return address;
  }

  /** A content with the addresses of its registers' and threads' pieces in place of them, holding those pieces. */
  private contentPieces(content: ModuleContent): { registers: Record<string, Address>; threads: Address[] } {
    return {
      ...content,
      registers: Object.fromEntries(Object.entries(content.registers).map(([register, stored]) => [register, this.registerAddress(stored)])),
      threads: content.threads.map((thread) => this.threadAddress(thread)),
    };
  }

}
