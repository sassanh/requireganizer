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
    this.link({ id: registry.shownId, store }, registry.productLevel, listedModules(registry));
  }

  /**
   * Hold a store of the product level and of every module of a state of the
   * project, none of them shown, such as a state its history keeps, each
   * linked to the others as `applyModuleContext` links the project's;
   * `storeOf` then gives each.
   */
  linkState(state: ProjectState): void {
    if (state.modulesEnabled) {
      this.link(null, state.productLevel, visibleModules(state));
      return;
    }
    for (const entry of visibleModules(state)) {
      const store = this.storeFor(entry);
      store?.setLinkedModules([]);
      store?.nameModule(null);
    }
  }

  /**
   * Link the product level and the modules `entries` names, in their order,
   * the shown one's store for its own, forgetting every other store. Each
   * module is linked to the product level and to every other module, and
   * named; the product level to none, as no item of it builds on a module.
   */
  private link(shown: { id: string; store: Store } | null, productLevel: ModuleContent, entries: readonly ModuleState[]): void {
    const owners: (Owner & { level?: "product" })[] = [
      { id: PRODUCT_LEVEL_ID, name: PRODUCT_LEVEL_LINKED_NAME, content: productLevel, level: "product" },
      ...entries,
    ];
    const kept = new Set(owners.map(({ id }) => id));
    for (const id of [...this.cache.keys()]) {
      if (!kept.has(id)) this.cache.delete(id);
    }
    const all: LinkedStore[] = [];
    for (const owner of owners) {
      const store = shown?.id === owner.id ? shown.store : this.storeFor(owner);
      if (store != null) all.push({ id: owner.id, name: owner.name, ...(owner.level == null ? {} : { level: owner.level }), store });
    }
    for (const entry of all) {
      const linked: LinkedModule[] =
        entry.level === "product"
          ? []
          : all
              .filter((other) => other !== entry)
              .map((other) => ({ id: other.id, name: other.name, ...(other.level == null ? {} : { level: other.level }), lookup: other.store.lookup }));
      entry.store.setLinkedModules(linked);
      entry.store.nameModule(entry.level === "product" ? null : entry.name);
    }
  }
}
