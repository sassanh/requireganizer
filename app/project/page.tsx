"use client";
import { ArrowBack } from "@mui/icons-material";
import {
  Alert,
  AlertTitle,
  AppBar,
  Box,
  Button,
  LinearProgress,
  Stack,
  Toolbar,
  Typography,
} from "@mui/material";
import { observer } from "mobx-react-lite";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";

import { ActionTooltip } from "actions/ActionHint";
import { switchModuleShortcut } from "actions/actions";
import { AgentsButton, LetInPrompt } from "agents/ui";
import { PersistentAlert, ProjectActionsMenu } from "components";
import { notify } from "components/notices";
import { ConfirmationHost, ScopeAgentsTab, ScopeWorkingSign, ThreadsControls } from "delegation/ui";
import { HistoryControls, PreviewControls, RestorePointsControls } from "history/ui";
import {
  isEditableTarget,
  isOverlayTarget,
  useShortcut,
  type ShortcutBinding,
} from "hooks/shortcuts";
import { getUserFacingErrorMessage } from "lib/errors";
import { previewHref, previewOf } from "lib/routes";
import { rememberedModule, rememberModule } from "lib/viewState";
import { scopeDisplayName } from "modules";
import { EnableModulesDialog, ModulesPage } from "modules/ui";
import { useLinkOpen, usePersistence, useProject } from "projectContext";
import { Factory } from "screens";
import { OutsideChangeDialog } from "storage/ui";
import { Store, useStore } from "store";
import { threadDockContext, useWorkflowSlots } from "workflow/ui";

/** Delegation's agent work sign, on each card of the list of modules. */
const workingSignOf = (scopeId: string) => <ScopeWorkingSign scopeId={scopeId} />;

/** A bar across the top of the page while what it shows is on its way. */
function LoadingBar({ label }: { label: string }) {
  return <LinearProgress aria-label={label} sx={{ position: "fixed", top: 0, left: 0, right: 0, zIndex: (theme) => theme.zIndex.appBar + 1 }} />;
}

function Home() {
  const store = useStore();
  const { dock } = useWorkflowSlots();
  const [threadDock, setThreadDock] = useState<HTMLElement | null>(null);
  const {
    status,
    activeProject,
    persistenceError,
    selectProject,
    takeOverProject,
    backToProjects,
    clearPersistenceError,
    modulesEnabled,
    modules,
    shownId,
    switchModule,
    preview,
    bringingState,
    openPreview,
    closePreview,
  } = useProject();
  const shownName = scopeDisplayName({ modulesEnabled, modules }, shownId);
  const persistence = usePersistence();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [enablingModules, setEnablingModules] = useState(false);

  const projectId = searchParams.get("id") ?? "";

  useEffect(() => {
    if (!projectId || activeProject?.id === projectId) return;
    let cancelled = false;
    void persistence.projects.list().then((projects) => {
      if (cancelled) return;
      const projectMeta = projects.find((p) => p.id === projectId);
      if (projectMeta) {
        void selectProject(projectMeta.id, projectMeta.name);
      } else {
        router.push("/");
      }
    });
    return () => {
      cancelled = true;
    };
  }, [projectId, activeProject, selectProject, router, persistence]);

  // `?view=modules` shows the list of modules in place of the open module,
  // so the browser's back returns to the module it was opened from.
  const showingModules = modulesEnabled && searchParams.get("view") === "modules";
  const openModules = useCallback(() => {
    if (!modulesEnabled) {
      setEnablingModules(true);
      return;
    }
    const next = new URLSearchParams(window.location.search);
    next.set("view", "modules");
    router.push(`${pathname}?${next.toString()}`);
  }, [modulesEnabled, pathname, router]);
  const closeEnablingModules = useCallback(() => setEnablingModules(false), []);
  // Opening a module from the list lands on the register asked for, or else
  // on the register this page remembers for it.
  const openModule = useCallback(
    (id: string, register?: string) => {
      const next = new URLSearchParams(window.location.search);
      next.delete("view");
      if (id !== shownId) {
        next.set("module", id);
        next.delete("step");
        next.delete("unit");
      }
      if (register != null) {
        next.set("step", register);
        next.delete("unit");
      }
      router.push(`${pathname}?${next.toString()}`);
    },
    [shownId, pathname, router],
  );

  // The shortcut and the module's name in the header go to the list of modules, and from it back to the open module.
  const toggleModules = useCallback(
    () => (showingModules ? openModule(shownId) : openModules()),
    [showingModules, openModule, shownId, openModules],
  );

  const modulesBinding = useMemo<ShortcutBinding>(
    () => ({
      id: "show-modules",
      ...switchModuleShortcut,
      when: (event) =>
        activeProject?.id === projectId &&
        !isEditableTarget(event.target) &&
        !isOverlayTarget(event.target),
      action: toggleModules,
    }),
    [activeProject, projectId, toggleModules],
  );
  useShortcut(modulesBinding);

  // `?module=` is the open project's module pointer: navigation into a
  // module (deep link, back button) switches to it; whenever the interface
  // itself switches, the effect below writes the pointer back.
  const seenModuleParamRef = useRef<string | null>(null);
  // A host that restarts opens the project on its first module. While the
  // link is down, the address is forgotten as seen, so once the link opens
  // again the page goes back to the module it names, not writing the first
  // one over it.
  const linkOpen = useLinkOpen();
  useEffect(() => {
    if (!linkOpen) seenModuleParamRef.current = null;
  }, [linkOpen]);
  const pendingUrlModuleRef = useRef<string | null>(null);
  const [refusedUrlModules, noteRefusedUrlModule] = useReducer(
    (count: number) => count + 1,
    0,
  );
  // The module this page last showed comes back once when the project
  // opens here without a module in the address. Until that switch lands,
  // the pointer effects wait, so they never undo it.
  const restoringRef = useRef<{ projectId: string; scopeId: string | null } | null>(null);
  useEffect(() => {
    if (activeProject?.id !== projectId || !modulesEnabled) return;
    if (restoringRef.current?.projectId === projectId) return;
    const remembered = rememberedModule(projectId);
    const wanted = searchParams.get("module") == null && remembered != null && remembered !== shownId ? remembered : null;
    restoringRef.current = { projectId, scopeId: wanted };
    if (wanted == null) return;
    void switchModule(wanted).finally(() => {
      if (restoringRef.current?.scopeId === wanted) restoringRef.current = { projectId, scopeId: null };
      noteRefusedUrlModule();
    });
  }, [activeProject, projectId, modulesEnabled, searchParams, shownId, switchModule]);
  const restoring = () => restoringRef.current?.scopeId != null;
  useEffect(() => {
    if (activeProject?.id !== projectId || !modulesEnabled || restoring()) return;
    rememberModule(projectId, shownId);
  }, [activeProject, projectId, modulesEnabled, shownId, refusedUrlModules]);
  useEffect(() => {
    if (activeProject?.id !== projectId || !modulesEnabled || restoring()) return;
    const inUrl = searchParams.get("module");
    const seen = seenModuleParamRef.current;
    seenModuleParamRef.current = inUrl;
    if (inUrl === seen) return;
    if (inUrl == null || inUrl === shownId) return;
    pendingUrlModuleRef.current = inUrl;
    void switchModule(inUrl).then((switched) => {
      if (switched || pendingUrlModuleRef.current !== inUrl) return;
      // Unknown id: the state-owns-URL effect below rewrites the pointer.
      pendingUrlModuleRef.current = null;
      noteRefusedUrlModule();
    });
  }, [activeProject, projectId, modulesEnabled, searchParams, shownId, switchModule]);

  useEffect(() => {
    if (activeProject?.id !== projectId || !modulesEnabled || restoring()) return;
    const inUrl = searchParams.get("module");
    if (inUrl === shownId) {
      pendingUrlModuleRef.current = null;
      return;
    }
    // A URL-driven switch is landing: the URL already names the destination.
    if (pendingUrlModuleRef.current != null && pendingUrlModuleRef.current === inUrl) {
      return;
    }
    const next = new URLSearchParams(searchParams.toString());
    next.set("module", shownId);
    // Arriving from another module lands on the register this page remembers
    // for it, with no unit of the other module focused.
    if (inUrl != null) {
      next.delete("step");
      next.delete("unit");
    }
    router.replace(`${pathname}?${next.toString()}`);
  }, [activeProject, projectId, modulesEnabled, searchParams, shownId, router, pathname, refusedUrlModules]);

  // `?preview=` names the earlier state the page shows in place of the
  // project now, so a preview survives a reload and the browser's back and
  // forward reach it. One that is no longer kept shows the project now.
  const previewParam = searchParams.get("preview");
  useEffect(() => {
    if (activeProject?.id !== projectId || status !== "ready") return;
    const target = previewOf(previewParam);
    if (target == null) {
      closePreview();
      return;
    }
    if (preview?.target.kind === target.kind && preview.target.id === target.id) return;
    openPreview(target).catch((error: unknown) => {
      notify(getUserFacingErrorMessage(error, "That earlier state could not be shown, so the project shows as it is now."), "error");
      router.replace(previewHref(pathname, window.location.search, null));
    });
  }, [activeProject, projectId, status, previewParam, preview, openPreview, closePreview, router, pathname]);

  // For easier debugging store is saved under window.store variable in development environment
  useEffect(() => {
    if (process.env.NODE_ENV !== "production") {
      (window as unknown as { store: Store }).store = store;
    }
  }, [store]);

  if (status === "elsewhere" && activeProject?.id === projectId) {
    return (
      <Stack sx={{ alignItems: "center", py: 6, px: 2 }}>
        <Alert
          severity="info"
          sx={{ maxWidth: 700, width: "100%" }}
          action={
            <Stack direction="row" sx={{ gap: 1 }}>
              <Button color="inherit" size="small" component={Link} href="/" onClick={() => void backToProjects()}>
                Projects
              </Button>
              <Button color="inherit" size="small" onClick={() => void takeOverProject()}>
                Use it here
              </Button>
            </Stack>
          }
        >
          {activeProject.name} is open in another tab.
        </Alert>
      </Stack>
    );
  }

  if (status === "failed" && activeProject?.id === projectId) {
    return (
      <Stack sx={{ alignItems: "center", py: 6, px: 2 }}>
        <Alert
          severity="error"
          sx={{ maxWidth: 700, width: "100%" }}
          action={
            <Stack direction="row" sx={{ gap: 1 }}>
              <Button color="inherit" size="small" component={Link} href="/" onClick={() => void backToProjects()}>
                Projects
              </Button>
              <Button
                color="inherit"
                size="small"
                onClick={() => void selectProject(activeProject.id, activeProject.name)}
              >
                Try again
              </Button>
            </Stack>
          }
        >
          <AlertTitle>{activeProject.name} could not be opened</AlertTitle>
          {persistenceError}
        </Alert>
      </Stack>
    );
  }

  if (
    status !== "ready" ||
    !activeProject ||
    activeProject.id !== projectId
  ) {
    return <LoadingBar label="Opening the project" />;
  }

  return (
    <>
      {bringingState && <LoadingBar label="Loading that state of the project" />}
      {persistenceError && (
        <PersistentAlert severity="warning" onClose={clearPersistenceError}>
          {persistenceError}
        </PersistentAlert>
      )}
      <AppBar
        position="fixed"
        elevation={0}
        color="inherit"
        sx={preview == null ? { borderBottom: 1, borderColor: "divider" } : { borderBottom: 3, borderColor: "warning.main" }}
      >
        <Toolbar disableGutters sx={{ px: { xs: 2, md: 3 }, gap: 1.5 }}>
          <Button
            component={Link}
            href="/"
            variant="text"
            startIcon={<ArrowBack />}
            onClick={backToProjects}
          >
            Projects
          </Button>
        <ProjectActionsMenu onShowModules={openModules} />
        <Stack direction="row" sx={{ flexGrow: 1, alignItems: "center", gap: 1, minWidth: 0 }}>
          <Typography variant="h6" noWrap>
            {activeProject.name}
          </Typography>
          {shownName != null ? (
            <ActionTooltip name={showingModules ? `Back to ${shownName}` : "Modules"} shortcut={switchModuleShortcut}>
              <Button variant="text" color="inherit" onClick={toggleModules} sx={{ textTransform: "none", minWidth: 0 }}>
                <Typography variant="h6" component="span" color="text.secondary" noWrap>
                  / {shownName}
                </Typography>
              </Button>
            </ActionTooltip>
          ) : null}
          <ScopeWorkingSign scopeId={shownId} />
        </Stack>
        <PreviewControls />
        <ThreadsControls />
        <AgentsButton tabs={[{ label: "Modules", content: <ScopeAgentsTab /> }]} />
        <HistoryControls />
        <RestorePointsControls />
        </Toolbar>
      </AppBar>
      {/* Official fixed-AppBar spacer: reserves exactly the toolbar height. */}
      <Toolbar />
      <threadDockContext.Provider value={threadDock}>
      <Stack
        direction="row"
        sx={{
          alignItems: "flex-start",
          gap: 2,
          // Fills the remaining viewport below the fixed-AppBar spacer so the
          // conversation sidebar can size itself to 100% of this row.
          height: { xs: "calc(100% - 56px)", sm: "calc(100% - 64px)" },
        }}
      >
        <Box
          sx={{
            flexGrow: 1,
            minWidth: 0,
            minHeight: 0,
            height: "100%",
            display: "flex",
            flexDirection: "column",
            overflow: "hidden",
          }}
        >
          <Box sx={{ flexGrow: 1, minHeight: 0, minWidth: 0, display: "flex" }}>
            {showingModules ? (
              <ModulesPage onOpen={openModule} cardSlot={workingSignOf} />
            ) : (
              <Suspense fallback={null}>
                <Factory />
              </Suspense>
            )}
          </Box>
          {dock?.()}
        </Box>
        {/* Docked threads show here, at the row's full height; it takes no room while it shows none. */}
        <Box ref={setThreadDock} sx={{ display: "flex", height: "100%", flexShrink: 0, "&:empty": { display: "none" } }} />
      </Stack>
      </threadDockContext.Provider>
      <ConfirmationHost />
      <LetInPrompt />
      <OutsideChangeDialog />
      <EnableModulesDialog open={enablingModules} onClose={closeEnablingModules} />
    </>
  );
}

const ProjectPage = observer(Home);

/** The project named in the query; the query is read on the client, under a suspense boundary. */
export default function ProjectRoute() {
  return (
    <Suspense fallback={null}>
      <ProjectPage />
    </Suspense>
  );
}
