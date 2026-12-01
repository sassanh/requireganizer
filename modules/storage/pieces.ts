import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";

import { isRecord, parseJson } from "lib/json";
import type { Thread } from "workflow";

import { serializeCanonical } from "./canonicalJson";
import { parseModuleEntry, parseProject } from "./parseProject";
import {
  PROJECT_SCHEMA_VERSION,
  type ModuleContent,
  type ModuleState,
  type ProjectState,
  type RegisterContent,
  type StoredItem,
} from "./projectState";

/** The SHA-256 of a piece's bytes, in hex: what names it. */
export type Address = string;

/**
 * Where a piece sits in a state: the project without the product level and
 * its modules, the product level or a module without its registers and
 * threads, a register without its items, an item, or a thread.
 */
export type PieceLevel = "project" | "product level" | "module" | "register" | "item" | "thread";

export interface Piece {
  bytes: string;
  level: PieceLevel;
  /** The pieces this one names, with their levels. */
  children: readonly (readonly [Address, PieceLevel])[];
}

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
  if (level === "item" || level === "thread") return [];
  const node = parseJson(bytes, "A stored piece");
  if (!isRecord(node)) return [];
  switch (level) {
    case "project":
      return [
        ...(typeof node.productLevel === "string" ? [[node.productLevel, "product level"] as const] : []),
        ...textsOf(node.modules).map((address) => [address, "module"] as const),
      ];
    case "register":
      return textsOf(node.items).map((address) => [address, "item"] as const);
    case "product level":
    case "module":
      return contentChildren(node.content);
  }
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
  archivedAt: string | null;
}

/**
 * The pieces of the states a session keeps, by address. A state's address
 * is its project piece's. Equal values make equal pieces, so a state shares
 * every piece it did not change with the states before it.
 *
 * Subtrees are recognised by object: store snapshots share every object
 * that did not change, so an unchanged item, thread, register or module costs a
 * lookup, never a new hash.
 */
/** The module contents a piece store keeps by address at most, for the states put together one after another. */
const KEPT_MODULE_CONTENTS = 64;

export class PieceStore {
  private readonly pieces = new Map<Address, Piece>();
  private readonly addresses = new WeakMap<object, Address>();
  private readonly modules = new WeakMap<ModuleContent, { id: string; name: string; archivedAt: string | null; address: Address }>();
  /**
   * The module contents last read or held, by their module's address, so a
   * state put together reads only the modules it does not share with them;
   * the oldest give way.
   */
  private readonly moduleContents = new Map<Address, ModuleContent>();
  /** The product level's piece by its content, as `modules` keeps each module's. */
  private readonly productLevels = new WeakMap<ModuleContent, Address>();
  /** The product level's contents last read or held, by their address, as `moduleContents` keeps modules'. */
  private readonly productLevelContents = new Map<Address, ModuleContent>();

  get(address: Address): Piece | undefined {
    return this.pieces.get(address);
  }

  has(address: Address): boolean {
    return this.pieces.has(address);
  }

  /** Hold every piece of a state, and return its address. */
  addressOf(state: ProjectState): Address {
    const productLevel = this.productLevelAddress(state.productLevel);
    const modules = state.modules.map((module) => this.moduleAddress(module));
    return this.hold(
      "project",
      { schemaVersion: PROJECT_SCHEMA_VERSION, modulesEnabled: state.modulesEnabled, productLevel, modules },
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
    this.pieces.set(address, { bytes, level, children: childrenOf(level, bytes) });
    return true;
  }

  /** Every held piece the given states consist of. */
  reachable(roots: Iterable<Address>): Set<Address> {
    return this.walk(roots).reached;
  }

  /** Whether every piece of the state at an address is held, so it can be put together. */
  holdsWhole(address: Address): boolean {
    return this.walk([address]).whole;
  }

  /** The held pieces the given states consist of, and whether none of theirs is missing. */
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
      for (const [child] of piece.children) pending.push(child);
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
  }

  /** The held piece at an address, read; throws when it is not held. */
  private read(address: Address): Record<string, unknown> {
    const piece = this.pieces.get(address);
    if (piece == null) throw new Error(`The piece ${address} is missing.`);
    return parseJson(piece.bytes, "A stored piece") as Record<string, unknown>;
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
        archivedAt: (node.archivedAt as string | null) ?? null,
        ...this.contentPiecesAt(moduleAddress, node),
      };
    });
  }

  /** The product level of the state at an address, with the addresses of its pieces, read without putting it together. */
  productLevelAt(address: Address): ContentPieces {
    const productLevelAddress = this.read(address).productLevel as Address;
    return this.contentPiecesAt(productLevelAddress, this.read(productLevelAddress));
  }

  /** The addresses of the pieces of the product level's or a module's piece, read. */
  private contentPiecesAt(address: Address, node: Record<string, unknown>): ContentPieces {
    const content = node.content as Record<string, unknown>;
    return { address, registers: content.registers as Record<string, Address>, threads: textsOf(content.threads) };
  }

  /** Whether the state at an address has its modules turned on. */
  modulesEnabledAt(address: Address): boolean {
    return this.read(address).modulesEnabled === true;
  }

  /** The address of a module's piece, holding its pieces. */
  moduleAddressOf(module: ModuleState): Address {
    return this.moduleAddress(module);
  }

  /** Whether a content of the product level or of a module is the one `pieces` names: the same registers and threads, held from then on. */
  namesContent(pieces: ContentPieces, content: ModuleContent): boolean {
    const held = this.contentPieces(content);
    return serializeCanonical(held.registers) === serializeCanonical(pieces.registers) && held.threads.join(" ") === pieces.threads.join(" ");
  }

  /** The piece of a module or of the product level put together, its content whole, unchecked: only for a piece of a state the parser read. */
  private contentNode(address: Address): Record<string, unknown> {
    const recognised = (pieceAddress: Address, value: object): object => {
      this.addresses.set(value, pieceAddress);
      return value;
    };
    const leaf = (pieceAddress: Address): object => recognised(pieceAddress, this.read(pieceAddress));
    const piece = this.read(address);
    const node = piece.content as Record<string, unknown>;
    const registers = Object.fromEntries(
      Object.entries(node.registers as Record<string, Address>).map(([register, registerAddress]) => {
        const stored = this.read(registerAddress);
        return [register, recognised(registerAddress, { ...stored, items: textsOf(stored.items).map(leaf) })];
      }),
    );
    return { ...piece, content: { ...node, registers, threads: textsOf(node.threads).map(leaf) } };
  }

  /** One module of a held state, put together from its pieces and read by the one project parser. */
  moduleAt(moduleAddress: Address): ModuleState {
    const known = this.moduleContents.get(moduleAddress) ?? null;
    const node = known == null ? this.contentNode(moduleAddress) : this.read(moduleAddress);
    const read = parseModuleEntry(node, known);
    this.recognise(read, moduleAddress);
    return read;
  }

  /** A module's content as kept by its address from now on, the newest last. */
  private recognise(module: ModuleState, address: Address): void {
    this.modules.set(module.content, { id: module.id, name: module.name, archivedAt: module.archivedAt, address });
    this.moduleContents.delete(address);
    this.moduleContents.set(address, module.content);
    if (this.moduleContents.size > KEPT_MODULE_CONTENTS) this.moduleContents.delete(this.moduleContents.keys().next().value!);
  }

  /** A thread's piece, read. */
  threadAt(address: Address): Thread {
    return this.read(address) as unknown as Thread;
  }

  /** An item's piece, read. */
  itemAt(address: Address): StoredItem {
    return this.read(address) as unknown as StoredItem;
  }

  /** A register's piece, read: its content, with the addresses of its items' pieces, in its order, in place of its items. */
  registerAt(address: Address): Omit<RegisterContent, "items"> & { items: Address[] } {
    const node = this.read(address);
    return { ...(node as unknown as Omit<RegisterContent, "items">), items: textsOf(node.items) };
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
    const knownProductLevel = this.productLevelContents.get(productLevelAddress) ?? null;
    const productLevel = knownProductLevel == null ? this.contentNode(productLevelAddress).content : knownProductLevel;
    const moduleAddresses = textsOf(project.modules);
    const known = moduleAddresses.map((moduleAddress) => this.moduleContents.get(moduleAddress) ?? null);
    const modules = moduleAddresses.map((moduleAddress, index) => (known[index] == null ? this.contentNode(moduleAddress) : this.read(moduleAddress)));
    const state = parseProject({ ...project, productLevel, modules }, { productLevel: knownProductLevel, modules: known });
    this.recogniseProductLevel(state.productLevel, productLevelAddress);
    state.modules.forEach((module, index) => this.recognise(module, moduleAddresses[index]!));
    return state;
  }

  private hold(level: PieceLevel, node: unknown, children: (readonly [Address, PieceLevel])[]): Address {
    const bytes = serializeCanonical(node);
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
    return this.cached(item, () => this.hold("item", item, []));
  }

  private threadAddress(thread: Thread): Address {
    return this.cached(thread, () => this.hold("thread", thread, []));
  }

  private registerAddress(register: RegisterContent): Address {
    return this.cached(register, () => {
      const items = register.items.map((item) => this.itemAddress(item));
      return this.hold("register", { ...register, items }, items.map((address) => [address, "item"] as const));
    });
  }

  /** The address of the product level's piece, holding its pieces. */
  private productLevelAddress(content: ModuleContent): Address {
    const known = this.productLevels.get(content);
    if (known != null && this.pieces.has(known)) {
      this.recogniseProductLevel(content, known);
      return known;
    }
    const pieces = this.contentPieces(content);
    const address = this.hold("product level", { content: pieces }, contentChildren(pieces));
    this.recogniseProductLevel(content, address);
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

  /** The product level's content as kept by its address from now on, the newest last. */
  private recogniseProductLevel(content: ModuleContent, address: Address): void {
    this.productLevels.set(content, address);
    this.productLevelContents.delete(address);
    this.productLevelContents.set(address, content);
    if (this.productLevelContents.size > KEPT_MODULE_CONTENTS) this.productLevelContents.delete(this.productLevelContents.keys().next().value!);
  }

  private moduleAddress(module: ModuleState): Address {
    const known = this.modules.get(module.content);
    if (
      known != null &&
      known.id === module.id &&
      known.name === module.name &&
      known.archivedAt === module.archivedAt &&
      this.pieces.has(known.address)
    ) {
      this.recognise(module, known.address);
      return known.address;
    }
    const content = this.contentPieces(module.content);
    const address = this.hold("module", { id: module.id, name: module.name, archivedAt: module.archivedAt, content }, contentChildren(content));
    this.recognise(module, address);
    return address;
  }
}
