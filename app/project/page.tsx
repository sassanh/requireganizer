"use client";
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
import { startTransition, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { ActionTooltip } from "actions/ActionHint";
import { switchModuleShortcut } from "actions/actions";
import { type AgentSlots, AgentsButton, LetInPrompt } from "agents/ui";
import { PersistentAlert, ProjectActionsMenu } from "components";
import { notifyFailure } from "components/notices";
import { AgentOpenThreads, AgentScopes, ConfirmationHost, ScopeAgentsTab, ScopeNameThreads, ScopeOpenThreads, ScopeWorkingSign, ThreadsControls, useAvailableAgents } from "delegation/ui";
import { HistoryControls, PreviewControls, RestorePointsControls } from "history/ui";
import {
  isEditableTarget,
  isOverlayTarget,
  useShortcut,
  type ShortcutBinding,
} from "hooks/shortcuts";
import { type AskedPlace, noteShownFocus, subscribePlaceRequests } from "lib/placeRequests";
import { placeHref, previewHref, previewOf } from "lib/routes";
import { scopeDisplayName } from "modules";
import { EnableModulesDialog, ModulesPage, ProjectSearch } from "modules/ui";
import { usePersistence, useProject } from "projectContext";
import { Factory } from "screens";
import { OutsideChangeDialog } from "storage/ui";
import { Store, useStore } from "store";
import { threadDockContext, useWorkflowSlots } from "workflow/ui";

/** Delegation's agent work sign and the count of open threads, on each card of the list of modules. */
const cardSlotOf = (scopeId: string) => (
  <>
    <ScopeWorkingSign scopeId={scopeId} />
    <ScopeOpenThreads scopeId={scopeId} />
  </>
);

/** Delegation's count of an agent's open threads, and the modules it is the agent of. */
const agentSlots: AgentSlots = {
  badge: (agentId) => <AgentOpenThreads agentId={agentId} />,
  info: (agentId) => <AgentScopes agentId={agentId} />,
};

/** A bar across the top of the page while what it shows is on its way. */
function LoadingBar({ label }: { label: string }) {
  return <LinearProgress aria-label={label} sx={{ position: "fixed", top: 0, left: 0, right: 0, zIndex: (theme) => theme.zIndex.appBar + 1 }} />;
}

const pathButtonStyle = { textTransform: "none", minWidth: 0, px: 1 } as const;

function PathSeparator() {
  return (
    <Typography variant="h6" component="span" color="text.secondary" aria-hidden>
      /
    </Typography>
  );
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
    reportFocus,
  } = useProject();
  const availableAgents = useAvailableAgents();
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

  // `?module=` names the module this page shows, or the product level; each
  // page shows its own, and nothing else keeps it. `?view=modules` shows the
  // list of modules in its place, so the browser's back returns to the
  // module it was opened from.
  const moduleParam = searchParams.get("module");
  const showingModules = modulesEnabled && searchParams.get("view") === "modules";
  // The module the header's path ends at; while the list of modules shows, or modules are off, it ends at the project.
  const openModuleName = showingModules ? null : scopeDisplayName({ modulesEnabled, modules }, shownId);
  const previewParam = searchParams.get("preview");
  // Until the page shows the module its address names, it shows no module,
  // so none it did not ask for is shown, told the host as focused or handed
  // the address's unit and thread.
  const moduleSettled = !modulesEnabled || showingModules || preview != null || shownId === moduleParam;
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
  // on its first register.
  const openModule = useCallback(
    (id: string, register?: string) => {
      const next = new URLSearchParams(window.location.search);
      next.delete("view");
      if (id !== next.get("module")) {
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
    [pathname, router],
  );
  // A module added from the list becomes the one the list goes back to.
  const moduleAdded = useCallback(
    (id: string) => {
      const next = new URLSearchParams(window.location.search);
      next.set("module", id);
      next.delete("step");
      next.delete("unit");
      router.replace(`${pathname}?${next.toString()}`);
    },
    [pathname, router],
  );

  // A place asked for from anywhere on the page, the list of modules
  // included, such as after undo, shows by its address. `asked` changes with
  // the address, in one transition: it says only that the place was asked
  // for, so it takes the focus again when the address names it already, or
  // that the focus stays where it is.
  const [asked, setAsked] = useState<AskedPlace | null>(null);
  const askedTaken = useCallback((taken: AskedPlace) => setAsked((current) => (current === taken ? null : current)), []);
  useEffect(
    () =>
      subscribePlaceRequests((request) =>
        startTransition(() => {
          router.push(placeHref(pathname, window.location.search, request, modulesEnabled), { scroll: false });
          setAsked({ keepsFocus: request.keepsFocus });
        }),
      ),
    [modulesEnabled, pathname, router],
  );

  // While the list of modules shows, the focus is in no module. A preview's
  // focus is not the project's, so it is said again once the preview closes.
  useEffect(() => {
    if (status !== "ready" || !showingModules) return;
    noteShownFocus(null);
    reportFocus(null);
  }, [status, showingModules, preview, reportFocus]);

  // The shortcut goes to the list of modules, and from it back to the open module.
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

  // The page shows the module its address names. With none named, or one
  // that cannot show, such as an archived one, it shows the list of modules.
  // When modules are turned on, the module shown until then is the only one,
  // and it stays shown. An earlier state may lack the module: while one is
  // shown or asked for, the address keeps it for when the project shows as
  // it is now again.
  const modulesWereOnRef = useRef<{ projectId: string; on: boolean } | null>(null);
  useEffect(() => {
    if (activeProject?.id !== projectId || status !== "ready") return;
    const before = modulesWereOnRef.current;
    modulesWereOnRef.current = { projectId, on: modulesEnabled };
    if (!modulesEnabled) return;
    if (moduleParam != null && switchModule(moduleParam)) return;
    if (moduleParam == null && searchParams.get("view") === "modules") return;
    if (previewParam != null || preview != null) return;
    const next = new URLSearchParams(searchParams.toString());
    next.delete("step");
    next.delete("unit");
    next.delete("thread");
    next.delete("message");
    if (moduleParam == null && before?.projectId === projectId && !before.on) {
      next.set("module", shownId);
    } else {
      next.delete("module");
      next.set("view", "modules");
    }
    router.replace(`${pathname}?${next.toString()}`);
  }, [activeProject, projectId, status, modulesEnabled, modules, moduleParam, searchParams, previewParam, preview, shownId, switchModule, router, pathname]);

  // `?preview=` names the earlier state the page shows in place of the
  // project now, so a preview survives a reload and the browser's back and
  // forward reach it. One that is no longer kept shows the project now.
  useEffect(() => {
    if (activeProject?.id !== projectId || status !== "ready") return;
    const target = previewOf(previewParam);
    if (target == null) {
      closePreview();
      return;
    }
    if (preview?.target.kind === target.kind && preview.target.id === target.id) return;
    openPreview(target).catch((error: unknown) => {
      notifyFailure(error, "That earlier state could not be shown, so the project shows as it is now.");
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
        {/* The path to what the page shows: each name but the last opens what it names. It gives way before the open search does. */}
        <Stack
          component="nav"
          aria-label="Breadcrumb"
          direction="row"
          sx={{ flexGrow: 1, flexShrink: 1000, alignItems: "center", gap: 0.5, minWidth: 0 }}
        >
          <Button
            component={Link}
            href="/"
            variant="text"
            color="inherit"
            onClick={backToProjects}
            sx={{ ...pathButtonStyle, flexShrink: 0 }}
          >
            <Typography variant="h6" component="span" color="text.secondary" noWrap>
              Projects
            </Typography>
          </Button>
          <PathSeparator />
          {openModuleName != null ? (
            <ActionTooltip name="Modules" shortcut={switchModuleShortcut}>
              <Button variant="text" color="inherit" onClick={openModules} sx={pathButtonStyle}>
                <Typography variant="h6" component="span" color="text.secondary" noWrap>
                  {activeProject.name}
                </Typography>
              </Button>
            </ActionTooltip>
          ) : (
            <Typography variant="h6" aria-current="page" noWrap sx={{ px: 1 }}>
              {activeProject.name}
            </Typography>
          )}
          <ProjectActionsMenu onEnableModules={openModules} />
          {openModuleName != null ? (
            <>
              <PathSeparator />
              <Typography variant="h6" aria-current="page" noWrap sx={{ px: 1 }}>
                {openModuleName}
              </Typography>
            </>
          ) : null}
          {showingModules ? null : (
            <>
              <ScopeNameThreads scopeId={shownId} />
              <ScopeWorkingSign scopeId={shownId} />
            </>
          )}
        </Stack>
        <PreviewControls />
        <ProjectSearch shownScopeId={showingModules ? null : shownId} onOpenModule={openModule} />
        <ThreadsControls />
        <AgentsButton tabs={[{ label: "Modules", content: <ScopeAgentsTab /> }]} agentSlots={agentSlots} available={availableAgents} />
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
              <ModulesPage onOpen={openModule} onAdded={moduleAdded} cardSlot={cardSlotOf} />
            ) : !moduleSettled ? (
              <LoadingBar label="Opening the module" />
            ) : (
              <Suspense fallback={null}>
                <Factory asked={asked} onAskedTaken={askedTaken} />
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
