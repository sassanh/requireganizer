"use client";
import Button from "@mui/material/Button";
import DefaultPropsProvider from "@mui/material/DefaultPropsProvider";
import { ThemeProvider } from "@mui/material/styles";
import { AppRouterCacheProvider } from "@mui/material-nextjs/v15-appRouter";
import { saveAs } from "file-saver";
import { comparer, computed } from "mobx";
import { observer } from "mobx-react-lite";
import { memo, useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";

import { browserTemplates, memorySessions } from "agents";
import { agentsContext, type AgentsPageValue } from "agents/ui";
import { cascadesContext, type CascadesPageValue, CascadesWorkflowSlots } from "cascades/ui";
import Link from "components/Link";
import { NoticeHost } from "components/NoticeHost";
import PersistentAlert from "components/PersistentAlert";
import ProjectStopped from "components/ProjectStopped";
import { connectWebSocket, linkInProcess, linkUrlFor, servedFiles } from "connection";
import { AskToUnpark, AutoAssignSwitch, canReviewThread, delegationContext, type DelegationPageValue, DelegationWorkflowSlots, openThreadReview, SendInThread, threadReviewCount, WhyNotAsk } from "delegation/ui";
import { PROJECT_HOST_LOCATION } from "deployment";
import { DomainModelWorkflowSlots } from "domain-model/ui";
import type { ListedRestorePoint } from "history";
import { archivedModuleSummaries, type ModuleSummary, moduleSummaries, namedScopes } from "modules";
import { type ConnectionStatus, ProjectClient } from "project-client";
import { ProjectHost } from "project-host";
import { ProjectSession } from "project-session";
import { type ExportOptions, webProjectAuthority } from "storage";
import { webPersistence } from "storage/persistence";
import { storeContext } from "store";
import { threadFilesContext, threadUploadsContext } from "workflow/ui";

import { projectContext, type ProjectContextValue } from "./projectContext";
import { theme } from "./theme";

/** One visible module as the interface sees it. */
export type { ModuleSummary } from "modules";

/**
 * How this build reaches its project host. A page build runs the host in
 * this page, with browser storage and the page's AI settings, over the same
 * kind of link a server would serve; a server build connects to the server
 * that served the page.
 */
interface ProjectConnection {
  client: ProjectClient;
  /** The host's session, when it runs in this page. */
  session: ProjectSession | null;
}

/** The page's IANA time zone, whose calendar the host keeps restore points by. */
function pageTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** The project the page's address names, which a host that serves each project at a link of its own serves at that project's link. */
function projectOfAddress(): string | null {
  // A page rendered ahead of time has no address; it links once it runs in a browser.
  if (typeof window === "undefined") return null;
  const { pathname, search } = window.location;
  if (pathname !== "/project" && !pathname.startsWith("/project/")) return null;
  return new URLSearchParams(search).get("id");
}

function connectProject(): ProjectConnection {
  if (PROJECT_HOST_LOCATION === "server") {
    return {
      session: null,
      client: new ProjectClient((projectId, options) => connectWebSocket(linkUrlFor(window.location.href, projectId, options)), {
        timeZone: pageTimeZone(),
        linkedProject: projectOfAddress(),
        files: servedFiles,
      }),
    };
  }
  // Every tab builds its own host; the lock makes one of them the project's writer.
  const session = new ProjectSession(webPersistence, { authority: webProjectAuthority });
  const host = new ProjectHost(session, browserTemplates(), memorySessions());
  return { session, client: new ProjectClient(() => linkInProcess(host), { timeZone: pageTimeZone(), files: webPersistence.files }) };
}

/** The name of an export's file: the project's, and for a restore point its name or that it was automatic, and when it was made. */
function exportFileName(projectName: string, restorePoint?: ListedRestorePoint): string {
  if (restorePoint == null) return `${projectName}.json`;
  const at = new Date(restorePoint.at);
  const twoDigits = (value: number): string => String(value).padStart(2, "0");
  const date = `${at.getFullYear()}-${twoDigits(at.getMonth() + 1)}-${twoDigits(at.getDate())}`;
  const time = `${twoDigits(at.getHours())}.${twoDigits(at.getMinutes())}`;
  return `${projectName}, ${restorePoint.name ?? "automatic restore point"} ${date} ${time}.json`;
}

let isStoreReloadNeeded = true;

/** What the page lists of modules while no project is open. */
const NO_MODULES = { modules: [] as ModuleSummary[], archivedModules: [] as ModuleSummary[], modulesEnabled: false, scopes: [] as ReturnType<typeof namedScopes> };

/**
 * Values the providers below hand to every component that reads them, made
 * once: a new object on each render would render every reader again.
 */
const CACHE_OPTIONS = {};
const DEFAULT_PROPS = {
  MuiLink: { component: Link },
  MuiButtonBase: { LinkComponent: Link },
  MuiTab: { LinkComponent: Link },
};

/**
 * The theme, style cache and default props around the page. Memoized, so a
 * new session snapshot renders only the contexts that changed, not every
 * component under these providers.
 */
const PageShell = memo(function PageShell({
  children,
  connection,
  onTryAgain,
}: {
  children: React.ReactNode;
  connection: ConnectionStatus;
  onTryAgain: () => void;
}) {
  return (
    <AppRouterCacheProvider options={CACHE_OPTIONS}>
      <ThemeProvider theme={theme}>
        <DefaultPropsProvider value={DEFAULT_PROPS}>
          {children}
          <NoticeHost />
          {connection.state === "reconnecting" && (
            <PersistentAlert severity="warning">{connection.message}</PersistentAlert>
          )}
          {connection.state === "stopped" && <ProjectStopped message={connection.message} onTryAgain={onTryAgain} />}
          {connection.state === "failed" && (
            <PersistentAlert severity="error">
              {connection.message}{" "}
              <Button color="inherit" size="small" onClick={() => window.location.reload()}>
                Reload
              </Button>
            </PersistentAlert>
          )}
        </DefaultPropsProvider>
      </ThemeProvider>
    </AppRouterCacheProvider>
  );
});

/** The project, its agents and Delegation around the page, following the modules the open project lists as they change. */
export default observer(function Providers({ children }: { children: React.ReactNode }) {
  const [{ session, client }] = useState(() => {
    isStoreReloadNeeded = false;
    return connectProject();
  });
  const sessionState = useSyncExternalStore(
    client.subscribe,
    client.getSnapshot,
    client.getSnapshot,
  );
  const { status, activeProject, persistenceError, outsideChange, store, shown } =
    sessionState;
  const shownId = status === "ready" ? sessionState.shownId : "";
  // What the page lists of the open project's modules, the same object while it stays as it was.
  const modulesView = useMemo(
    () =>
      computed(
        () =>
          status === "ready"
            ? { modules: moduleSummaries(store, shownId), archivedModules: archivedModuleSummaries(store), modulesEnabled: store.modulesEnabled, scopes: namedScopes(store) }
            : NO_MODULES,
        { equals: comparer.structural },
      ),
    [status, store, shownId],
  );
  const { modules, archivedModules, modulesEnabled, scopes } = modulesView.get();
  const projectName = activeProject?.name ?? null;
  const preview = useSyncExternalStore(client.subscribe, client.getPreview, client.getPreview);
  const bringingState = useSyncExternalStore(client.subscribe, client.getBringingState, client.getBringingState);
  // A preview is no place in the history, so it has nothing to undo or redo.
  const history = sessionState.status === "ready" && preview == null ? sessionState.history : null;
  const agents = useSyncExternalStore(client.subscribe, client.agents.getView, client.agents.getView);
  const delegation = useSyncExternalStore(client.subscribe, client.delegation.getView, client.delegation.getView);
  const cascades = useSyncExternalStore(client.subscribe, client.cascades.getView, client.cascades.getView);
  const { storage, projectLinks } = useSyncExternalStore(
    client.subscribe,
    client.getHostInfo,
    client.getHostInfo,
  );
  const connection = useSyncExternalStore(
    client.subscribe,
    client.getConnectionStatus,
    client.getConnectionStatus,
  );
  useEffect(() => client.open(), [client]);

  useEffect(() => {
    if (session == null) return;
    if (isStoreReloadNeeded) {
      session.reloadStore();
      isStoreReloadNeeded = false;
    }
    session.start();
    return () => session.dispose();
  }, [session]);

  // The host lives in this tab: never leave project changes unsaved when
  // the tab goes away. A hidden tab may be closed or discarded without
  // another event, and `pagehide` is the last one a closing tab gets.
  useEffect(() => {
    if (session == null) return;
    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") session.flush();
    };
    const handlePageHide = () => session.flush();
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("pagehide", handlePageHide);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("pagehide", handlePageHide);
    };
  }, [session]);

  const exportProject = useCallback(
    async (options: ExportOptions, restorePoint?: ListedRestorePoint): Promise<void> => {
      if (projectName == null) return;
      const contents = await client.exportProject(options, restorePoint?.id);
      saveAs(new Blob([contents], { type: "application/json" }), exportFileName(projectName, restorePoint));
    },
    [client, projectName],
  );

  const contextValue = useMemo((): ProjectContextValue => ({
    status,
    activeProject,
    persistenceError,
    outsideChange,
    openChangedProject: client.openChangedProject,
    keepShownProject: client.keepShownProject,
    leaveProjectRemoved: client.leaveProjectRemoved,
    history,
    undo: client.undo,
    redo: client.redo,
    listSteps: client.listSteps,
    goTo: client.goTo,
    listRestorePoints: client.listRestorePoints,
    differenceFromNow: client.differenceFromNow,
    itemHistory: client.itemHistory,
    preview,
    bringingState,
    openPreview: client.openPreview,
    closePreview: client.closePreview,
    reportFocus: client.reportFocus,
    withFocusMove: client.withFocusMove,
    moduleStore: client.moduleStore,
    moduleStoreNow: client.moduleStoreNow,
    makeRestorePoint: client.makeRestorePoint,
    restoreToRestorePoint: client.restoreToRestorePoint,
    pinRestorePoint: client.pinRestorePoint,
    unpinRestorePoint: client.unpinRestorePoint,
    deleteRestorePoint: client.deleteRestorePoint,
    storage,
    persistence: client.persistence,
    deleteProject: client.deleteProject,
    renameListedProject: client.renameListedProject,
    showProjects: client.showProjects,
    projectLinks: projectLinks ?? null,
    selectProject: client.selectProject,
    takeOverProject: client.takeOverProject,
    backToProjects: client.backToProjects,
    clearPersistenceError: client.clearPersistenceError,
    modules,
    modulesEnabled,
    shownId,
    enableModules: client.enableModules,
    addModule: client.addModule,
    switchModule: client.switchModule,
    archiveModule: client.archiveModule,
    archivedModules,
    bringBackModule: client.bringBackModule,
    renameModule: client.renameModule,
    moveModule: client.moveModule,
    renameProject: client.renameProject,
    createProject: client.createProject,
    importNewProject: client.importNewProject,
    importProjectFile: client.importProjectFile,
    exportProject,
  }), [client, status, activeProject, persistenceError, outsideChange, history, preview, bringingState, storage, projectLinks, modules, modulesEnabled, shownId, archivedModules, exportProject]);

  const agentsValue = useMemo((): AgentsPageValue => ({ client: client.agents, view: agents }), [client, agents]);

  const delegationValue = useMemo(
    (): DelegationPageValue => ({ shownScopeId: shownId, scopes, scopeStore: client.moduleStore, withAssignment: client.withAssignment, client: client.delegation, view: delegation }),
    [client, delegation, shownId, scopes],
  );

  // Delegation gives Cascades the ways to choose the agent a thread goes to.
  const cascadesValue = useMemo(
    (): CascadesPageValue => ({
      client: client.cascades,
      view: cascades,
      scopes: delegationValue.scopes,
      scopeStore: client.moduleStore,
      askToUnpark: (place) => <AskToUnpark place={place} />,
      sendInThread: (props) => <SendInThread {...props} />,
      askToReview: { can: canReviewThread, open: (place, at) => void openThreadReview(place, at), count: threadReviewCount },
      whyNotAsk: (place, show) => <WhyNotAsk place={place} show={show} />,
      autoAssign: (place) => <AutoAssignSwitch place={place} />,
    }),
    [client, cascades, delegationValue.scopes],
  );

  return (
    <projectContext.Provider value={contextValue}>
      <agentsContext.Provider value={agentsValue}>
        <delegationContext.Provider value={delegationValue}>
          <cascadesContext.Provider value={cascadesValue}>
            {/* The shell's theme reaches what the modules' slots show beside the page too, such as going through a cascade. */}
            <PageShell connection={connection} onTryAgain={client.tryAgain}>
              <threadFilesContext.Provider value={client.messageFiles}>
                <threadUploadsContext.Provider value={client.uploads}>
                  <DelegationWorkflowSlots>
                    <CascadesWorkflowSlots>
                      <DomainModelWorkflowSlots>
                        <storeContext.Provider value={shown}>{children}</storeContext.Provider>
                      </DomainModelWorkflowSlots>
                    </CascadesWorkflowSlots>
                  </DelegationWorkflowSlots>
                </threadUploadsContext.Provider>
              </threadFilesContext.Provider>
            </PageShell>
          </cascadesContext.Provider>
        </delegationContext.Provider>
      </agentsContext.Provider>
    </projectContext.Provider>
  );
});
