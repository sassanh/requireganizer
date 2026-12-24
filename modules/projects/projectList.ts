import { EMPTY_HISTORY, type ProjectHistory } from "history";
import { UserFacingError } from "lib/errors";
import { type DeleteOptions, hasProjectName, ProjectOpenError, type ProjectIdentity } from "lib/projectStorage";
import { blankProjectState } from "modules";
import { type BesideProject, NOTHING_BESIDE, PieceStore, type ProjectAuthority, type ProjectState } from "storage";
import type { PersistenceAdapter } from "storage/persistence";
import { newId } from "utilities";

import { importedProject } from "./imported";

/** What the record keeps beside a project that a new project may start with. */
type NewBeside = Omit<BesideProject, "modules">;

/** The session's open project, as the project list reaches it. */
export interface OpenProject {
  /**
   * The project the session has open, opening or failed to open, with
   * whether it is ready; null when it has none, or another session holds it.
   */
  open(): { project: ProjectIdentity; ready: boolean } | null;
  /** Write what waits to be written, then close the open project, for every page and coding agent the session serves. */
  close(): void;
  /** Rename the open project, as it is renamed while open. */
  rename(name: string): Promise<void>;
  /** The time zone the page reported, for the history of a project made now; null when none did. */
  timeZone(): string | null;
}

/**
 * The stored projects as the projects overview changes them: creating,
 * importing, renaming and deleting each. A project open in the session is
 * renamed there and deleted only once closed; one that another session,
 * such as another tab, holds is renamed there, and deleted only once it
 * gives it up.
 */
export class ProjectList {
  private readonly persistence: PersistenceAdapter;
  private readonly authority: ProjectAuthority | null;
  private readonly session: OpenProject;

  constructor(persistence: PersistenceAdapter, authority: ProjectAuthority | null, session: OpenProject) {
    this.persistence = persistence;
    this.authority = authority;
    this.session = session;
  }

  /** Create an empty project. Rejects when the name is empty or another project has it. */
  create = async (name: string): Promise<ProjectIdentity> => {
    const trimmed = name.trim();
    if (trimmed.length === 0) throw new UserFacingError("Name the project.");
    const projects = await this.persistence.projects.list();
    if (hasProjectName(projects, trimmed)) throw new UserFacingError(`A project named “${trimmed}” already exists.`);
    const project = { id: newId(), name: trimmed };
    await this.storeNew(project, blankProjectState());
    return project;
  };

  /**
   * Store the project an exported file holds as a new one, under `name`, or
   * named after the file when none is given, leaving every other project as
   * it was. Rejects with what is wrong with the file, or when the name given
   * is empty or another project has it, storing nothing.
   */
  importNew = async (text: string, fileName: string, name?: string): Promise<ProjectIdentity> => {
    const projects = await this.persistence.projects.list();
    let chosen: string;
    if (name == null) {
      const baseName = fileName.replace(/\.json$/i, "").trim() || "Imported project";
      chosen = baseName;
      for (let suffix = 1; hasProjectName(projects, chosen); suffix += 1) chosen = `${baseName} (${suffix})`;
    } else {
      chosen = name.trim();
      if (chosen.length === 0) throw new UserFacingError("Name the project.");
      if (hasProjectName(projects, chosen)) throw new UserFacingError(`A project named “${chosen}” already exists.`);
    }
    const imported = importedProject(text, fileName);
    const project = { id: newId(), name: chosen };
    const { cascades, agents, delegation } = imported.beside;
    await this.storeNew(project, imported.state, { ...NOTHING_BESIDE, cascades, agents, delegation });
    return project;
  };

  /**
   * Rename a project the project list shows, open or not. Rejects when the
   * name is empty or another project has it. An open project is renamed as
   * the session renames it; one that is not is renamed in storage, refused
   * while another session, such as another tab, holds it.
   */
  rename = async (projectId: string, name: string): Promise<void> => {
    const open = this.session.open();
    if (open?.ready === true && open.project.id === projectId) {
      await this.session.rename(name);
      return;
    }
    const trimmed = name.trim();
    if (trimmed.length === 0) throw new UserFacingError("Name the project.");
    const projects = await this.persistence.projects.list();
    if (!projects.some(({ id }) => id === projectId)) throw new UserFacingError("That project no longer exists.");
    if (hasProjectName(projects.filter(({ id }) => id !== projectId), trimmed)) {
      throw new UserFacingError(`A project named “${trimmed}” already exists.`);
    }
    const claim = await this.authority?.claim(projectId, { takeOver: false });
    if (claim === null) throw new UserFacingError("This project is open in another tab. Rename it there.");
    try {
      await this.persistence.projects.rename(projectId, trimmed);
    } finally {
      claim?.release();
    }
  };

  /**
   * Remove a project with its history and pieces. One the session has open
   * is refused with `ProjectOpenError`, unless `closeOpen`, which closes it
   * first, for every page and coding agent the session serves. One another
   * session, such as another tab, holds is refused the same way, unless
   * `closeOpen`, which has that session give it up first.
   */
  delete = async (projectId: string, options: DeleteOptions = {}): Promise<void> => {
    const closeOpen = options.closeOpen === true;
    const open = this.session.open();
    if (open != null && open.project.id === projectId) {
      if (!closeOpen) throw new ProjectOpenError(`${open.project.name} is open.`);
      this.session.close();
    }
    const authority = this.authority;
    let claim = await authority?.claim(projectId, { takeOver: false });
    if (claim === null) {
      if (!closeOpen) {
        const name = (await this.persistence.projects.list()).find(({ id }) => id === projectId)?.name ?? "This project";
        throw new ProjectOpenError(`${name} is open in another tab.`);
      }
      // The other tab writes what it has and gives the project up, so nothing of it is written back once it is deleted.
      claim = await authority!.claim(projectId, { takeOver: true });
    }
    try {
      await this.persistence.projects.delete(projectId, options);
    } finally {
      claim?.release();
    }
    authority?.announceDeleted?.(projectId);
  };

  /** Store a project storage does not hold yet, with a record that names it as written. */
  private storeNew(project: ProjectIdentity, state: ProjectState, beside: NewBeside = NOTHING_BESIDE): Promise<void> {
    const pieces = new PieceStore();
    const address = pieces.addressOf(state);
    const history: ProjectHistory = { ...EMPTY_HISTORY, currentState: address, timeZone: this.session.timeZone() };
    return this.persistence.projects.create({
      project,
      state,
      address,
      pieces: [...pieces.reachable([address])].map((piece) => [piece, pieces.get(piece)!.bytes] as const),
      writing: { lastWritten: null, writing: address, history, ...NOTHING_BESIDE, ...beside, otherImports: {} },
      written: { lastWritten: address, writing: null, history, ...NOTHING_BESIDE, ...beside, otherImports: {} },
      overOutsideChange: false,
    });
  }
}
