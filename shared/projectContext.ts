"use client";
import { createContext, useContext } from "react";

import type { ProjectLinks } from "connection";
import type {
  FocusPlace,
  HistoryPosition,
  ListedRestorePoint,
  ListedSteps,
  PreviewTarget,
  StateDifference,
  StepListTarget,
} from "history";
import type { DeleteOptions, ImportProgress, ProjectIdentity } from "lib/projectStorage";
import type { ModuleSummary } from "modules";
import type { ShownPreview } from "project-client";
import type { ProjectSessionStatus } from "project-session";
import type { ExportOptions, OutsideChange } from "storage";
import type { ClientPersistence, StorageTraits } from "storage/persistence";
import type { Store } from "store";
import type { ItemHistory, SignatureFocusMove } from "workflow";

/**
 * The open project as the interface sees it. Every operation is a request to
 * the project host and settles once the host has applied it and this page's
 * replica shows the result.
 */
export interface ProjectContextValue {
  status: ProjectSessionStatus;
  activeProject: ProjectIdentity | null;
  persistenceError: string | null;
  /** How the stored project changed outside Requireganizer; null while it has not. */
  outsideChange: OutsideChange | null;
  /** Open the project as storage now holds it. */
  openChangedProject: () => Promise<void>;
  /** Write the shown project over the changed or removed one. */
  keepShownProject: () => Promise<void>;
  /** Close the project removed outside Requireganizer and forget its history, writing nothing where it was. */
  leaveProjectRemoved: () => Promise<void>;
  /** Where the open project is in its history; null while no project is open or an earlier state is previewed. */
  history: HistoryPosition | null;
  /** Resolves to where the focus goes, or null to leave it where it is. */
  undo: () => Promise<FocusPlace | null>;
  redo: () => Promise<FocusPlace | null>;
  /** Every kept step, newest first, with what it added, changed or removed, then the start, before the oldest of them. */
  listSteps: () => Promise<ListedSteps>;
  /** Go to how the project was after a step or before the oldest of them, recording no step. */
  goTo: (target: StepListTarget) => Promise<void>;
  /** The kept restore points, newest first. */
  listRestorePoints: () => Promise<ListedRestorePoint[]>;
  /** What bringing back the project as it was after a kept step or at a restore point would add, change or remove. */
  differenceFromNow: (target: PreviewTarget) => Promise<StateDifference>;
  /** An item's history: when it was added and each version it had, read when asked for; null for an item the scope does not store. */
  itemHistory: (scopeId: string, itemId: string) => Promise<ItemHistory | null>;
  /** The earlier state the page shows, read only, in place of the project now; null while it shows the project now. */
  preview: ShownPreview | null;
  /** Whether another state of the project is on its way to the page: a preview opening, a step gone to, a restore point restored. */
  bringingState: boolean;
  /** Show an earlier state in place of the project now; rejects, showing the project now, when it is no longer kept. */
  openPreview: (target: PreviewTarget) => Promise<void>;
  closePreview: () => void;
  /** Tell the project where the spec owner's focus is. */
  reportFocus: (place: FocusPlace | null) => void;
  /** Make a change that sends `move` with it; resolves to the unit the change moved the spec owner's focus to, null for none. */
  withFocusMove: (move: SignatureFocusMove, run: () => unknown) => Promise<string | null>;
  /** The model of a module, or of the product level by `PRODUCT_LEVEL_ID`, of what the page shows; null for one it holds none of. */
  moduleStore: (scopeId: string) => Store | null;
  /** The model `moduleStore` gives while no preview is shown: that of the project now. */
  moduleStoreNow: (scopeId: string) => Store | null;
  /** Rejects when the name is empty. */
  makeRestorePoint: (name: string) => Promise<void>;
  /** Restore the project to a restore point; itself a step undo takes back. */
  restoreToRestorePoint: (restorePointId: string) => Promise<void>;
  pinRestorePoint: (restorePointId: string) => Promise<void>;
  unpinRestorePoint: (restorePointId: string) => Promise<void>;
  deleteRestorePoint: (restorePointId: string) => Promise<void>;
  /** The storage behind the host: whether it holds one project, and its name. */
  storage: StorageTraits;
  /** The host's storage, for the project list. */
  persistence: ClientPersistence;
  /** Rejects while the project is open in another tab, and while it is open unless `closeOpen`, which closes it first. */
  deleteProject: (projectId: string, options?: DeleteOptions) => Promise<void>;
  /** Rename a project the list shows, open or not; rejects when the name is empty or taken. */
  renameListedProject: (projectId: string, name: string) => Promise<void>;
  /** Reach the project list before reading it, for a host that serves it at a link of its own. */
  showProjects: () => Promise<void>;
  /** How each project is reached, for a host that serves each at a link of its own, such as its MCP address; null otherwise. */
  projectLinks: ProjectLinks | null;
  /** A starting intent drafts the overview once the project opens. */
  selectProject: (id: string, name: string, options?: { overviewSeed?: string }) => Promise<void>;
  /** Open here the project another tab holds. */
  takeOverProject: () => Promise<void>;
  backToProjects: () => Promise<void>;
  clearPersistenceError: () => Promise<void>;
  /** Visible modules of the open project, in creation order. */
  modules: ModuleSummary[];
  modulesEnabled: boolean;
  /** The id of what this page shows: a module's, or `PRODUCT_LEVEL_ID` for the product level. */
  shownId: string;
  /** Rejects when the name is empty or taken. */
  enableModules: (name: string) => Promise<void>;
  /** Resolves with the id of the module added; rejects when the name is empty or taken. */
  addModule: (name: string) => Promise<string>;
  /** Show a module, or the product level by `PRODUCT_LEVEL_ID`, on this page alone; false when the id names nothing openable, such as an unknown or archived module. */
  switchModule: (id: string) => boolean;
  /** Archive a module; nothing for the last visible one. */
  archiveModule: (id: string) => Promise<void>;
  /** Archived modules of the open project, most recently archived first. */
  archivedModules: ModuleSummary[];
  bringBackModule: (id: string) => Promise<void>;
  /** Rejects when the name is empty, invalid, or taken. */
  renameModule: (id: string, name: string) => Promise<void>;
  /** Move a module to another place in the list, counting from 0. */
  moveModule: (id: string, place: number) => Promise<void>;
  /** Rejects when the name is empty or taken. */
  renameProject: (name: string) => Promise<void>;
  /** Rejects when the name is empty or taken. */
  createProject: (name: string) => Promise<ProjectIdentity>;
  /**
   * Import a file's text as a new project; rejects with what is wrong with
   * the file. `onProgress` hears what of it is done, as it goes.
   */
  importNewProject: (
    text: string,
    fileName: string,
    name?: string,
    onProgress?: (progress: ImportProgress) => void,
  ) => Promise<ProjectIdentity>;
  /** Import a file's text in place of the open project; rejects with what is wrong with the file, changing nothing. */
  importProjectFile: (text: string, fileName: string) => Promise<void>;
  /** Save an export of the project, or of one of its restore points, as a file. */
  exportProject: (options: ExportOptions, restorePoint?: ListedRestorePoint) => Promise<void>;
}

export const projectContext = createContext<ProjectContextValue | null>(null);

export const useProject = (): ProjectContextValue => {
  const value = useContext(projectContext);
  if (value == null) {
    throw new Error("useProject must be used inside Providers.");
  }
  return value;
};

/** The host's storage, reached through the project connection. */
export const usePersistence = (): ClientPersistence =>
  useProject().persistence;

/** The open project's id; null outside a project page, where links into it make no sense. */
export const useOpenProjectId = (): string | null =>
  useContext(projectContext)?.activeProject?.id ?? null;
