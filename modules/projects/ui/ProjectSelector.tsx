import {
  Add,
  ContentCopy,
  Delete,
  Edit,
  FolderOpen,
  Upload,
} from "@mui/icons-material";
import {
  Button,
  Card,
  CardActions,
  CardContent,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  Stack,
  Tooltip,
  Typography,
} from "@mui/material";
import Link from "next/link";
import { ChangeEvent, useEffect, useRef, useState } from "react";

import { PersistentAlert } from "components";
import { notify } from "components/notices";
import { getUserFacingErrorMessage } from "lib/errors";
import { hasProjectName, isProjectOpenError, type ProjectMeta } from "lib/projectStorage";
import { projectHref } from "lib/routes";
import { useProject } from "projectContext";

import ImportProgressDialog, { type ImportProgress } from "./ImportProgressDialog";
import ProjectNameDialog from "./ProjectNameDialog";

interface ProjectSelectorProps {
  onSelect: (id: string, name: string) => void;
}

/** A file chosen to import, the name the spec owner gives the project it holds, and the import once it started. */
interface PendingImport {
  text: string;
  fileName: string;
  name: string;
  progress: ImportProgress | null;
}

/** The project the spec owner asked to delete; `openMessage` says where it is open once deleting it was refused for that, so deleting it now closes it first. */
interface PendingDeletion {
  project: ProjectMeta;
  openMessage: string | null;
}

export default function ProjectSelector({ onSelect }: ProjectSelectorProps) {
  const { persistence, storage, projectLinks, showProjects, createProject, importNewProject, renameListedProject, deleteProject } = useProject();
  const [projects, setProjects] = useState<ProjectMeta[] | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [deletion, setDeletion] = useState<PendingDeletion | null>(null);
  const [pendingImport, setPendingImport] = useState<PendingImport | null>(null);
  const [renaming, setRenaming] = useState<{ project: ProjectMeta; name: string } | null>(null);
  const importInputRef = useRef<HTMLInputElement>(null);
  // Create and import await storage; a second submit meanwhile would pass
  // the duplicate-name check against the not-yet-updated list.
  const savingRef = useRef(false);
  const projectList = projects ?? [];

  useEffect(() => {
    // Browser storage is unavailable during server rendering. Loading it after
    // hydration keeps the initial markup deterministic. A host that serves the
    // list at a link of its own is reached there first.
    let cancelled = false;
    void showProjects()
      .then(() => persistence.projects.list())
      .then((storedProjects) => {
        if (!cancelled) setProjects(storedProjects);
      })
      .catch((listError: unknown) => {
        console.error("Could not list the projects.", listError);
        if (!cancelled) setProjects([]);
      });
    return () => {
      cancelled = true;
    };
  }, [persistence, showProjects]);

  // A storage that holds one project has one card to open, and nothing to
  // create or import once it holds it: deleting it makes room for another.
  const holdsItsProject = storage.singleProject && projectList.length > 0;
  const introduction = storage.singleProject
    ? projects !== null && projectList.length === 0
      ? `Create the project ${storage.name} will hold, or import one.`
      : null
    : "Select a project to continue, or create a new one.";

  /** Run a creation, then open the project it made. */
  const createThen = async (create: () => Promise<{ id: string; name: string }>, failure: string, done: () => void) => {
    if (savingRef.current) return;
    savingRef.current = true;
    try {
      const created = await create();
      setProjects(await persistence.projects.list());
      done();
      setError(null);
      onSelect(created.id, created.name);
    } catch (creationError) {
      console.error(failure, creationError);
      setError(creationError instanceof Error ? creationError.message : failure);
    } finally {
      savingRef.current = false;
    }
  };

  const handleCreate = async () => {
    const name = newName.trim();
    if (!name || projects == null || hasProjectName(projectList, name)) return;
    await createThen(() => createProject(name), `The project could not be saved in ${persistence.traits.name}.`, () => {
      setDialogOpen(false);
      setNewName("");
    });
  };

  const handleDelete = async ({ project, openMessage }: PendingDeletion) => {
    try {
      await deleteProject(project.id, { closeOpen: openMessage != null });
      setProjects((current) =>
        (current ?? []).filter(({ id }) => id !== project.id),
      );
      setDeletion(null);
      setError(null);
    } catch (storageError) {
      if (openMessage == null && isProjectOpenError(storageError)) {
        // Open somewhere: the spec owner confirms closing it there first.
        setDeletion({ project, openMessage: storageError instanceof Error ? storageError.message : `${project.name} is open.` });
        return;
      }
      console.error("Could not delete project.", storageError);
      setDeletion(null);
      setError(getUserFacingErrorMessage(storageError, `The project could not be deleted from ${persistence.traits.name}.`));
    }
  };

  const handleRename = async () => {
    if (renaming == null || savingRef.current) return;
    savingRef.current = true;
    try {
      await renameListedProject(renaming.project.id, renaming.name);
      setProjects(await persistence.projects.list());
      setRenaming(null);
      setError(null);
    } catch (renameError) {
      console.error("Could not rename the project.", renameError);
      setRenaming(null);
      setError(getUserFacingErrorMessage(renameError, `The project could not be renamed in ${persistence.traits.name}.`));
    } finally {
      savingRef.current = false;
    }
  };

  // A chosen file is read, then named by the spec owner, the file's name offered first.
  const handleImportFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      setPendingImport({ text, fileName: file.name, name: file.name.replace(/\.json$/i, "").trim(), progress: null });
    } catch (readError) {
      console.error("Could not read the file.", readError);
      setError(`${file.name} could not be read, and nothing changed. Try again.`);
    }
  };

  /** Change the import under way, for the file it is of. */
  const updateImport = (text: string, change: (progress: ImportProgress) => ImportProgress) =>
    setPendingImport((current) =>
      current?.text === text && current.progress != null ? { ...current, progress: change(current.progress) } : current,
    );

  // The file goes to the host, then the host builds the project from it; the
  // dialog shows each step, and the spec owner closes it or opens the project.
  const handleImport = async () => {
    if (pendingImport == null || pendingImport.progress != null || savingRef.current) return;
    const { text, fileName, name } = pendingImport;
    savingRef.current = true;
    setPendingImport({
      ...pendingImport,
      progress: { upload: "running", uploaded: 0, build: "waiting", error: null, created: null },
    });
    let uploaded = false;
    const onUploaded = (fraction: number) => {
      if (uploaded) return;
      uploaded = fraction >= 1;
      updateImport(text, (progress) => ({
        ...progress,
        uploaded: Math.max(progress.uploaded, fraction),
        ...(uploaded ? { upload: "done" as const, build: "running" as const } : {}),
      }));
    };
    try {
      const created = await importNewProject(text, fileName, name, onUploaded);
      setProjects(await persistence.projects.list());
      setError(null);
      updateImport(text, (progress) => ({ ...progress, upload: "done", uploaded: 1, build: "done", created }));
    } catch (importError) {
      console.error(`${fileName} was not imported.`, importError);
      const message = getUserFacingErrorMessage(importError, `${fileName} was not imported, and nothing changed. Try again.`);
      updateImport(text, (progress) =>
        uploaded
          ? { ...progress, build: "failed", error: message }
          : { ...progress, upload: "failed", build: "waiting", error: message },
      );
    } finally {
      savingRef.current = false;
    }
  };

  /** Copy where a coding agent reaches the project over MCP, for a host that serves each project at an address of its own. */
  const copyMcpAddress = (project: ProjectMeta) => {
    if (projectLinks == null) return;
    const address = new URL(`${projectLinks.mcpPath}${encodeURIComponent(project.id)}`, window.location.origin).toString();
    navigator.clipboard.writeText(address).then(
      () => notify(`Copied the MCP address of ${project.name}.`),
      () => notify("Could not copy the MCP address.", "error"),
    );
  };

  return (
    <Stack
      sx={{
        alignItems: "center",
        py: 6,
        gap: 4,
        maxWidth: 700,
        mx: "auto",
      }}
    >
      <Typography variant="h3">Requireganizer</Typography>
      {introduction != null && (
        <Typography variant="body1" sx={{ color: "text.secondary" }}>
          {introduction}
        </Typography>
      )}

      {error && (
        <PersistentAlert severity="error" onClose={() => setError(null)}>
          {error}
        </PersistentAlert>
      )}

      <Stack sx={{ gap: 2, width: "100%" }}>
        {projectList.map((project) => (
          <Card key={project.id} variant="outlined">
            <CardContent>
              <Typography variant="h6">{project.name}</Typography>
              <Typography variant="caption" sx={{ color: "text.disabled" }}>
                Last updated: {new Date(project.updatedAt).toLocaleString()}
              </Typography>
            </CardContent>
            <CardActions>
              <Button
                component={Link}
                href={projectHref(project.id)}
                startIcon={<FolderOpen />}
                onClick={() => onSelect(project.id, project.name)}
              >
                Open
              </Button>
              <Tooltip title="Rename">
                <IconButton
                  size="small"
                  aria-label={`Rename ${project.name}`}
                  onClick={() => setRenaming({ project, name: project.name })}
                  sx={{ ml: "auto" }}
                >
                  <Edit />
                </IconButton>
              </Tooltip>
              {projectLinks != null && (
                <Tooltip title="Copy MCP address">
                  <IconButton
                    size="small"
                    aria-label={`Copy the MCP address of ${project.name}`}
                    onClick={() => copyMcpAddress(project)}
                  >
                    <ContentCopy />
                  </IconButton>
                </Tooltip>
              )}
              <Tooltip title="Delete">
                <IconButton
                  size="small"
                  color="error"
                  aria-label={`Delete ${project.name}`}
                  onClick={() => setDeletion({ project, openMessage: null })}
                >
                  <Delete />
                </IconButton>
              </Tooltip>
            </CardActions>
          </Card>
        ))}

        {projects === null ? (
          <Typography
            variant="body1"
            sx={{ color: "text.secondary", textAlign: "center", py: 4 }}
          >
            Loading projects…
          </Typography>
        ) : projects.length === 0 && !storage.singleProject ? (
          <Typography
            variant="body1"
            sx={{ color: "text.secondary", textAlign: "center", py: 4 }}
          >
            No projects yet. Create one to get started.
          </Typography>
        ) : null}
      </Stack>

      {!holdsItsProject && (
        <Stack direction="row" sx={{ gap: 2 }}>
          <Button
            variant="contained"
            size="large"
            startIcon={<Add />}
            disabled={projects === null}
            onClick={() => setDialogOpen(true)}
          >
            New Project
          </Button>
          <Button
            variant="outlined"
            size="large"
            startIcon={<Upload />}
            disabled={projects === null}
            onClick={() => importInputRef.current?.click()}
          >
            Import Project
          </Button>
          <input
            hidden
            ref={importInputRef}
            type="file"
            accept=".json,application/json"
            onChange={(event) => void handleImportFile(event)}
          />
        </Stack>
      )}

      <ProjectNameDialog
        open={dialogOpen}
        title="New Project"
        action="Create"
        name={newName}
        others={projectList}
        onNameChange={setNewName}
        onClose={() => setDialogOpen(false)}
        onSubmit={() => void handleCreate()}
      />

      {pendingImport?.progress != null && (
        <ImportProgressDialog
          name={pendingImport.name.trim()}
          progress={pendingImport.progress}
          onClose={() => setPendingImport(null)}
          onOpen={(project) => {
            setPendingImport(null);
            onSelect(project.id, project.name);
          }}
        />
      )}

      <ProjectNameDialog
        open={pendingImport !== null && pendingImport.progress == null}
        title="Import Project"
        action="Import"
        name={pendingImport?.name ?? ""}
        others={projectList}
        onNameChange={(name) => setPendingImport((current) => (current == null ? null : { ...current, name }))}
        onClose={() => setPendingImport(null)}
        onSubmit={() => void handleImport()}
      />

      <ProjectNameDialog
        open={renaming !== null}
        title="Rename Project"
        action="Rename"
        name={renaming?.name ?? ""}
        others={projectList.filter(({ id }) => id !== renaming?.project.id)}
        onNameChange={(name) => setRenaming((current) => (current == null ? null : { ...current, name }))}
        onClose={() => setRenaming(null)}
        onSubmit={() => void handleRename()}
      />

      <Dialog open={deletion !== null} onClose={() => setDeletion(null)}>
        <DialogTitle>{deletion?.openMessage != null ? "Close and delete project?" : "Delete project?"}</DialogTitle>
        <DialogContent>
          {deletion?.openMessage != null ? (
            <>
              <Typography>{deletion.openMessage}</Typography>
              <Typography sx={{ mt: 2 }}>
                Deleting it closes it there first, for every page and coding agent that has it open, then deletes it
                and all of its generated data for good.
              </Typography>
            </>
          ) : (
            <Typography>
              {deletion == null
                ? "This project will be permanently deleted."
                : `“${deletion.project.name}” and all of its generated data will be permanently deleted.`}
            </Typography>
          )}
          {storage.singleProject && (
            <Typography sx={{ mt: 2, color: "text.secondary" }}>
              {`Only one project fits in ${storage.name}, so you can then create or import another in its place.`}
            </Typography>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDeletion(null)}>Cancel</Button>
          <Button
            color="error"
            variant="contained"
            onClick={() => {
              if (deletion) void handleDelete(deletion);
            }}
          >
            {deletion?.openMessage != null ? "Close and Delete" : "Delete Project"}
          </Button>
        </DialogActions>
      </Dialog>
    </Stack>
  );
}
