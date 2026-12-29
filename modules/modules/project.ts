import { runInAction } from "mobx";
import { applySnapshot, getEnv, getParent, getSnapshot, type Instance, types } from "mobx-state-tree";

import { type ModuleContent, type ProjectState, sharedWith } from "storage";
import { PRODUCT_LEVEL_WORKFLOW, type Store, storeModelOf, WORKFLOW } from "store";
import { newId } from "utilities";
import { type ProjectScope, type ScopeProject, ScopeLevel, scopeProject, takenBackOnFailure, type ThreadWorkRules, viewsOf } from "workflow";

import { PROJECT_MODULE_DEPENDENCIES } from "./dependencies";
import { historyUpdates } from "./itemHistory";
import { isOpenable, PRODUCT_LEVEL_ID, PRODUCT_LEVEL_LINKED_NAME, scopeDisplayName } from "./productLevel";
import { archivedModules, assertModuleNameAvailable, LEGACY_MODULE_ID, listedModules, normalizeModuleName, visibleModules, visibleModuleWithId } from "./registry";

/** A module of the project, its content following the workflow every module follows. */
const ModuleModel = types.model("Module", {
  id: types.identifier,
  name: types.string,
  /** Set while it is archived, hidden from the interface, with when it was, null where that is not known. */
  archived: types.maybeNull(types.frozen<{ readonly at: string | null }>()),
  content: storeModelOf(WORKFLOW),
});

type ModuleNode = Instance<typeof ModuleModel>;

/** The product level and every module of a project, archived ones included. */
function heldContents(project: { productLevel: Store; modules: readonly { content: Store }[] }): Store[] {
  return [project.productLevel, ...project.modules.map(({ content }) => content)];
}

/** What another module gives a project store to decide of its threads in place of parts of the stage rule, made once for the store. */
export type ThreadRulesOf = (project: ProjectStore) => ThreadWorkRules;

/** What a project store is made with besides its state. */
interface ProjectEnvironment {
  /** Whether it is an earlier state of the project, shown in a preview. */
  inPreview: boolean;
  threadRules: ThreadRulesOf | null;
}

/**
 * The open project as one live store: the product level and every module,
 * each following its own workflow, and the order the spec owner arranged
 * the modules in, which is no part of the project's state. Each scope of
 * items reads the others within it.
 */
const ProjectModel = types
  .model("Project", {
    /** The import in place of the project its state came from; null before any. */
    importId: types.maybeNull(types.string),
    modulesEnabled: types.boolean,
    productLevel: storeModelOf(PRODUCT_LEVEL_WORKFLOW),
    modules: types.array(ModuleModel),
    /** Module ids in the order the spec owner arranged them; a module it does not name follows those it names. History never records or brings it back. */
    arrangement: types.array(types.string),
  })
  .views((self): ScopeProject => {
    /** The store's thread rules, made the first time they are read, once the store is whole. */
    let threadRules: ThreadWorkRules | null | undefined;
    return scopeProject(
      {
        // The one place that says an archived module takes no part in the project: everything that reads the project's scopes follows it.
        namedScopes: () => {
          if (!self.modulesEnabled) return [];
          const held = (takesPart: boolean) => (module: ModuleNode): ProjectScope => ({ id: module.id, name: module.name, level: ScopeLevel.Module, scope: module.content, takesPart });
          return [
            { id: PRODUCT_LEVEL_ID, name: PRODUCT_LEVEL_LINKED_NAME, level: ScopeLevel.Product, scope: self.productLevel, takesPart: true },
            ...listedModules(self).map(held(true)),
            ...archivedModules(self).map(held(false)),
          ];
        },
        scopeIdOf: (scope) => (Object.is(scope, self.productLevel) ? PRODUCT_LEVEL_ID : (self.modules.find(({ content }) => Object.is(content, scope))?.id ?? null)),
        displayNameOf: (id) => scopeDisplayName(self, id),
        heldScopes: () => heldContents(self),
        inPreview: () => getEnv<ProjectEnvironment>(self).inPreview,
        threadRules: () => {
          if (threadRules === undefined) threadRules = getEnv<ProjectEnvironment>(self).threadRules?.(self as unknown as ProjectStore) ?? null;
          return threadRules;
        },
        scopeDependencies: () => PROJECT_MODULE_DEPENDENCIES,
      },
      viewsOf(self),
    );
  })
  .views((self) => {
    /** The product level by `PRODUCT_LEVEL_ID`, or a visible module by its id; null for an id that names neither. */
    const scopeWithId = (id: string): Store | null => (id === PRODUCT_LEVEL_ID ? self.productLevel : (visibleModuleWithId(self, id)?.content ?? null));
    /** What the page can show for an id: a visible module, or the product level while the project has modules turned on; null for any other. */
    const openableScope = (id: string): Store | null => (isOpenable(self, id) ? scopeWithId(id) : null);
    return {
      /** The modules that are not archived, in the order the spec owner arranged them: the one order every list of modules shows. */
      get listedModules(): ModuleNode[] {
        return listedModules(self);
      },
      /** The product level and every module, archived ones included. */
      get allScopes(): Store[] {
        return heldContents(self);
      },
      /** Those of `allScopes` that take part in the project: all but the archived modules. */
      get scopesTakingPart(): Store[] {
        return [self.productLevel, ...visibleModules(self).map(({ content }) => content)];
      },
      scopeWithId,
      openableScope,
      /** What `attempt` gives, made on the project itself; when it throws, every change it made is taken back whole. */
      takenBackOnFailure: <Result>(attempt: () => Result): Result => takenBackOnFailure(self, heldContents(self), attempt),
      /**
       * What `look` finds once `change` was made to the project itself, in one
       * step that nothing observing the project sees half done. The change is
       * taken back whole unless `keeps` keeps it for what was found, and when
       * anything throws.
       */
      tried<Result>(change: () => void, look: () => Result, keeps: (found: Result) => boolean = () => false): Result {
        const takenBack = new Error("Taken back.");
        let found: { result: Result } | null = null;
        runInAction(() => {
          try {
            takenBackOnFailure(self, heldContents(self), () => {
              change();
              found = { result: look() };
              if (!keeps(found.result)) throw takenBack;
            });
          } catch (error) {
            if (error !== takenBack) throw error;
          }
        });
        return (found as { result: Result } | null)!.result;
      },
      /** What the page shows for `id`: what it names where the project can show it, else the first listed module. */
      shownScope(id: string | null): Store {
        return (id == null ? null : openableScope(id)) ?? listedModules(self)[0]!.content;
      },
      /** The id of a scope of this project: the product level's, or its module's. */
      idOf(scope: Store): string {
        return scope === self.productLevel ? PRODUCT_LEVEL_ID : getParent<ModuleNode>(scope).id;
      },
      /** The project's state: what is stored, exported, compared and brought back. */
      get state(): ProjectState {
        const { arrangement: _arrangement, importId, ...state } = getSnapshot(self);
        return { ...(importId == null ? {} : { importId }), ...state } as unknown as ProjectState;
      },
    };
  })
  .actions((self) => ({
    /** Turn modules on, the one module listed until then taking `name`; nothing while they are on already. Throws when the name is refused. */
    enableModules(name: string) {
      if (self.modulesEnabled) return;
      const trimmed = normalizeModuleName(name);
      assertModuleNameAvailable(trimmed, self.modules);
      const only = listedModules(self)[0];
      self.modulesEnabled = true;
      if (only != null) only.name = trimmed;
    },
    /** Add an empty module named `name`, returning its id. Throws when the name is refused. */
    addModule(name: string): string {
      const trimmed = normalizeModuleName(name);
      assertModuleNameAvailable(trimmed, self.modules);
      const id = newId();
      self.modules.push({ id, name: trimmed, archived: null, content: {} });
      return id;
    },
    /** Rename a module; nothing while modules are off or for an id no module has. Throws when the name is refused. */
    renameModule(id: string, name: string) {
      const renamed = self.modules.find((candidate) => candidate.id === id);
      if (!self.modulesEnabled || renamed == null) return;
      const trimmed = normalizeModuleName(name);
      assertModuleNameAvailable(trimmed, self.modules.filter((other) => other !== renamed));
      renamed.name = trimmed;
    },
    /** Archive a module at `at`; nothing for the last visible one, or one not visible. */
    archiveModule(id: string, at: string) {
      const archived = visibleModuleWithId(self, id);
      if (archived == null || visibleModules(self).length <= 1) return;
      archived.archived = { at };
    },
    /** Bring an archived module back at the end of the list, as it was when it was archived. */
    bringBackModule(id: string) {
      const brought = self.modules.find((candidate) => candidate.id === id && candidate.archived != null);
      if (brought == null) return;
      brought.archived = null;
      self.arrangement.replace(self.arrangement.filter((arranged) => arranged !== id));
    },
    /** Record in each item's history what a change made at `at` did to it, from the state before the change. */
    recordItemHistory(before: ProjectState, at: string) {
      for (const update of historyUpdates(before, self.state, at)) {
        const scope = heldContents(self).find((candidate) => (candidate === self.productLevel ? PRODUCT_LEVEL_ID : getParent<ModuleNode>(candidate).id) === update.scopeId);
        const item = scope?.storedIndex.get(update.itemId)?.item;
        if (item == null) continue;
        if (item.addedAt !== update.addedAt) item.addedAt = update.addedAt;
        item.history = update.versions;
      }
    },
    /** Move a listed module to `place` in the list, counting from 0, the others keeping their order. */
    moveModule(id: string, place: number) {
      const listed = listedModules(self).map((module) => module.id);
      const from = listed.indexOf(id);
      if (from < 0) return;
      const to = Math.max(0, Math.min(listed.length - 1, Math.trunc(place)));
      if (to === from) return;
      const others = listed.filter((listedId) => listedId !== id);
      self.arrangement.replace([...others.slice(0, to), id, ...others.slice(to)]);
    },
  }));

export type ProjectStore = Instance<typeof ProjectModel>;

/**
 * Read another state of the project into `store`, its modules in
 * `arrangement`, every part that is as it was left as it is. As reading
 * another state in, it records no completion.
 */
export function takeState(store: ProjectStore, state: ProjectState, arrangement: readonly string[]): void {
  applySnapshot(store, { importId: null, ...sharedWith(store.state, state), arrangement: sharedWith(getSnapshot(store).arrangement, [...arrangement]) });
}

/** What the product level or a module holds before anyone has worked on it. */
const BLANK_CONTENT: ModuleContent = { registers: {}, threads: [] };

/** A project nobody has worked on yet: an empty product level and one hidden module, empty. */
export function blankProjectState(): ProjectState {
  return {
    modulesEnabled: false,
    productLevel: BLANK_CONTENT,
    modules: [{ id: LEGACY_MODULE_ID, name: LEGACY_MODULE_ID, archived: null, content: BLANK_CONTENT }],
  };
}

/**
 * The one way a state of a project becomes a live store, its modules in
 * `arrangement`; with `inPreview`, a store of an earlier state shown in a
 * preview, in which nothing is signable; with `threadRules`, what another
 * module decides of its threads in place of parts of the stage rule.
 */
export function createProjectStore(
  state: ProjectState,
  arrangement: readonly string[],
  { inPreview = false, threadRules = null }: { inPreview?: boolean; threadRules?: ThreadRulesOf | null } = {},
): ProjectStore {
  const environment: ProjectEnvironment = { inPreview, threadRules };
  return ProjectModel.create({ ...state, arrangement: [...arrangement] }, environment);
}
