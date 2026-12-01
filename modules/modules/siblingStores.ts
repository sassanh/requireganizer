import { whenIdle } from "lib/idle";
import type { ModuleContent, ModuleRegistry, ModuleState, ProjectState } from "storage";
import type { Store } from "store";
import type { LinkedModule } from "workflow";


import { createStoreOf, PRODUCT_LEVEL_ID, PRODUCT_LEVEL_LINKED_NAME } from "./productLevel";
import { listedModules, visibleModules } from "./registry";

/** The longest a module's store waits for an idle moment to build its items. */
const ITEMS_WAIT_MS = 1_000;

/** A store of the product level or of a module as linking reads it. */
interface LinkedStore {
  id: string;
  name: string;
  level?: "product";
  store: Store;
}

/** The product level or a module of a state, by its id, name and content. */
interface Owner {
  id: string;
  name: string;
  content: ModuleContent;
}

interface CacheEntry {
  content: ModuleContent;
  /** The content's JSON: a registry that crossed a connection holds equal copies, not the same objects. */
  text: string;
  store: Store;
}

/**
 * Read-only stores for the open project's product level and other modules,
 * rebuilt only when one's content changes. The authority's session and
 * every replica derive them from the registry they hold, so both resolve
 * dependencies on other modules' and the product level's items the same
 * way.
 */
export class SiblingModuleStores {
  private readonly cache = new Map<string, CacheEntry>();

  /** With `inPreview`, the stores are of an earlier state shown in a preview. */
  constructor(private readonly options: { inPreview?: boolean } = {}) {}

  private storeFor(entry: Owner): Store | null {
    const hit = this.cache.get(entry.id);
    if (hit?.content === entry.content) return hit.store;
    const text = JSON.stringify(entry.content);
    if (hit?.text === text) {
      hit.content = entry.content;
      return hit.store;
    }
    let created: Store;
    try {
      created = createStoreOf(entry.id, entry.content, this.options);
    } catch (error) {
      console.error(`${entry.id === PRODUCT_LEVEL_ID ? "The product level" : `Module “${entry.name}”`} could not be read.`, error);
      return null;
    }
    this.cache.set(entry.id, { content: entry.content, text, store: created });
    // A store builds its items, their index and their codes on first use, tens of milliseconds for a module of a thousand; while idle, so no request waits for it.
    whenIdle(() => {
      if (this.cache.get(entry.id)?.store === created) created.lookup.listItems();
    }, ITEMS_WAIT_MS);
    return created;
  }

  /** The read-only store of the product level or of another module of the open project, as last linked; null for one it holds none of. */
  storeOf(id: string): Store | null {
    return this.cache.get(id)?.store ?? null;
  }

  /**
   * Link the shown store and every other store to the product level and the
   * other modules of the project, in the order the list shows them, so a
   * dependency on another module's or the product level's item resolves,
   * and judges it out of date, the same way from every module.
   */
  applyModuleContext(store: Store, registry: ModuleRegistry | null): void {
    if (registry == null || !registry.modulesEnabled) {
      store.setLinkedModules([]);
      store.nameModule(null);
      return;
    }
    this.link(this.hold({ id: registry.shownId, store }, registry.productLevel, listedModules(registry)));
  }

  /**
   * Hold a store of the product level and of every module of a state of the
   * project, none of them shown, such as a state its history keeps, each
   * linked to the others as `applyModuleContext` links the project's, or to
   * none while the state has modules turned off; `storeOf` then gives each.
   */
  linkState(state: ProjectState): void {
    const held = this.hold(null, state.productLevel, visibleModules(state));
    if (state.modulesEnabled) {
      this.link(held);
      return;
    }
    for (const { store } of held) {
      store.setLinkedModules([]);
      store.nameModule(null);
    }
  }

  /**
   * Hold a store of the product level and of each module `entries` names,
   * in their order, the shown one's store for its own, forgetting every
   * other store.
   */
  private hold(shown: { id: string; store: Store } | null, productLevel: ModuleContent, entries: readonly ModuleState[]): LinkedStore[] {
    const owners: (Owner & { level?: "product" })[] = [
      { id: PRODUCT_LEVEL_ID, name: PRODUCT_LEVEL_LINKED_NAME, content: productLevel, level: "product" },
      ...entries,
    ];
    const kept = new Set(owners.map(({ id }) => id));
    for (const id of [...this.cache.keys()]) {
      if (!kept.has(id)) this.cache.delete(id);
    }
    const held: LinkedStore[] = [];
    for (const owner of owners) {
      const store = shown?.id === owner.id ? shown.store : this.storeFor(owner);
      if (store != null) held.push({ id: owner.id, name: owner.name, ...(owner.level == null ? {} : { level: owner.level }), store });
    }
    return held;
  }

  /**
   * Link each held store to the others: each module to the product level
   * and to every other module, and named; the product level to none, as no
   * item of it builds on a module.
   */
  private link(held: readonly LinkedStore[]): void {
    for (const entry of held) {
      const linked: LinkedModule[] =
        entry.level === "product"
          ? []
          : held
              .filter((other) => other !== entry)
              .map((other) => ({ id: other.id, name: other.name, ...(other.level == null ? {} : { level: other.level }), lookup: other.store.lookup }));
      entry.store.setLinkedModules(linked);
      entry.store.nameModule(entry.level === "product" ? null : entry.name);
    }
  }
}
