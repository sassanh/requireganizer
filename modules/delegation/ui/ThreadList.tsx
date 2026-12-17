"use client";

import { SmartToy } from "@mui/icons-material";
import { Box, Button, Chip, Popover, Stack, ToggleButton, ToggleButtonGroup, Tooltip, Typography } from "@mui/material";
import { observer } from "mobx-react-lite";
import { useState } from "react";

import { labelOfId } from "agents";
import { useAgents } from "agents/ui";
import { threadKey } from "cascades";
import { useCascade, useCascades } from "cascades/ui";
import InModule from "components/InModule";
import { attempt } from "components/notices";
import { howLongSince } from "lib/elapsed";
import { requestPlace } from "lib/placeRequests";
import type { Store } from "store";
import { inListOrder, type Thread, threadPlace } from "workflow";
import { CountedLabel, ItemPreviewProvider, THREAD_GRID, ThreadCard, ThreadRow, ThreadView, useWaitsForSpecOwner } from "workflow/ui";

import type { WaitingView } from "../host";
import { choicesFor } from "./choices";
import { useDelegation } from "./context";
import SendChoice from "./SendChoice";

/**
 * The ways to act on a thread waiting for an agent: assign it, while no
 * agent has it, or withdraw it; stop the agent that has it, or ask it to
 * continue; with why the agent it was last assigned to failed, until it is
 * assigned again. The one set of these actions, in the lists of threads and
 * in the thread itself.
 */
function WaitActions({ waiting }: { waiting: WaitingView }) {
  const { client, view, scopeStore } = useDelegation();
  const agents = useAgents().view;
  const store = scopeStore(waiting.scopeId);
  const failure = view.failures[threadKey({ scopeId: waiting.scopeId, threadId: waiting.thread.id })];
  const free = waiting.holder == null;
  return (
    <Stack direction="row" sx={{ alignItems: "center", columnGap: 1, flexWrap: "wrap" }}>
      {free && store != null && (
        <SendChoice
          label="Assign"
          variant="text"
          choices={choicesFor(agents, view, store, { scopeId: waiting.scopeId, register: waiting.register, threadId: waiting.thread.id })}
          onSend={(to) => {
            if (to != null) attempt(() => client.assignThread(waiting.key, to), "The thread could not be assigned.");
          }}
        />
      )}
      {free ? (
        <Button size="small" color="error" onClick={() => attempt(() => client.withdrawThread(waiting.key), "The thread could not be withdrawn.")}>
          Withdraw
        </Button>
      ) : (
        <>
          <Button
            size="small"
            disabled={waiting.continueProblem != null}
            title={waiting.continueProblem ?? undefined}
            onClick={() => attempt(() => client.continueThread(waiting.key), "The agent could not be asked to continue.")}
          >
            Continue
          </Button>
          <Button size="small" onClick={() => attempt(() => client.stopAgents([waiting.key]), "The agent could not be stopped.")}>
            Stop
          </Button>
        </>
      )}
      {free && failure != null && (
        <Typography variant="caption" color="error" sx={{ flexBasis: "100%" }}>
          “{labelOfId(agents.agents, failure.agentId)}” failed to answer it: {failure.why}
        </Typography>
      )}
    </Stack>
  );
}

/** Since when a thread waits for an agent, which agent has it and since when, or that no agent has it. */
export function waitText(waiting: WaitingView, agentLabelOf: (agentId: string) => string): string {
  const holder = waiting.holder == null ? "no agent has it" : `${agentLabelOf(waiting.holder.agentId)} has had it ${howLongSince(waiting.holder.since)}`;
  return `Waits for an agent ${howLongSince(waiting.since)}; ${holder}`;
}

/** That a thread waits for an agent, since when and who has it, then the ways to act on it. */
export function WaitControls({ waiting }: { waiting: WaitingView }) {
  const agents = useAgents().view.agents;
  return (
    <Stack direction="row" sx={{ alignItems: "center", columnGap: 1, flexWrap: "wrap" }}>
      <Typography variant="caption" color="text.secondary" sx={{ flexGrow: 1, minWidth: 0 }}>
        {waitText(waiting, (agentId) => labelOfId(agents, agentId))}
      </Typography>
      <WaitActions waiting={waiting} />
    </Stack>
  );
}

/**
 * That a thread waits for an agent, as the thread itself shows it at a
 * glance: a chip naming the agent that has it, or that none has it, with
 * since when on hover; then the ways to act on it.
 */
export function WaitRow({ waiting }: { waiting: WaitingView }) {
  const agents = useAgents().view.agents;
  const label = waiting.holder == null ? "No agent has it" : `${labelOfId(agents, waiting.holder.agentId)} · ${howLongSince(waiting.holder.since).replace(/^for /, "")}`;
  return (
    <>
      <Tooltip title={waitText(waiting, (agentId) => labelOfId(agents, agentId))}>
        <Chip size="small" icon={<SmartToy />} color={waiting.holder == null ? "warning" : "info"} variant="outlined" label={label} />
      </Tooltip>
      <WaitActions waiting={waiting} />
    </>
  );
}

/** A thread of a module, as the lists of threads show it, with its module and where it is. */
interface ListedThread {
  key: string;
  thread: Thread;
  /** Where the thread is, as `threadPlace` names it. */
  place: string;
  scopeId: string;
  scopeName: string | null;
  store: Store;
}

/** Every thread of the product level and every module of the open project. */
function useEveryThread(): ListedThread[] {
  const { scopes, scopeStore } = useDelegation();
  return scopes.flatMap(({ id, name }) => {
    const store = scopeStore(id);
    if (store == null) return [];
    return store.threads.map((thread) => ({ key: `${id} ${thread.id}`, thread, place: threadPlace(thread), scopeId: id, scopeName: name, store }));
  });
}

/** The lists of threads, one shown at a time, each with what it says while it holds none. */
const GROUPS = [
  { group: "waiting", label: "Waiting for you", empty: "No thread waits for you." },
  { group: "agent", label: "With an agent", empty: "No agent has a thread." },
  { group: "resolved", label: "Resolved", empty: "No resolved threads." },
] as const;
type Group = (typeof GROUPS)[number]["group"];

/** The threads of the product level and every module in their lists: those waiting for the spec owner, those an agent has, and the resolved, each in the order threads are listed. */
export function useThreadGroups(): Map<Group, ListedThread[]> {
  const waitsForSpecOwner = useWaitsForSpecOwner();
  const grouped = new Map<Group, ListedThread[]>(GROUPS.map(({ group }) => [group, []]));
  for (const listed of inListOrder(useEveryThread(), ({ thread }) => thread)) {
    grouped.get(listed.thread.resolution != null ? "resolved" : waitsForSpecOwner(listed.thread) ? "waiting" : "agent")!.push(listed);
  }
  return grouped;
}

/**
 * One thread of the lists: what it is on, the way there; its module and
 * register, and its unit when it is on one; while it waits for an agent,
 * since when, which agent has it and since when, or that no agent has it,
 * with the ways to act on it; and, once resolved, whether it was resolved
 * while its cascade was parked. What it is on opens the thread right there,
 * over the list, with a way to go to where it is.
 */
const Listed = observer(function Listed({ listed, onGo }: { listed: ListedThread; onGo: () => void }) {
  const { view } = useDelegation();
  const agents = useAgents().view.agents;
  const { thread, place, scopeId, scopeName, store } = listed;
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const openHere = (chip: HTMLElement) => setAnchor(anchor == null ? chip : null);
  const on = thread.unitId == null ? store.registerLabel(thread.register) : thread.removedUnit != null ? `${thread.removedUnit.name} (removed)` : store.unitLabel(thread.unitId);
  const cascade = useCascade({ scopeId, threadId: thread.id });
  const waiting = view.waiting.find((each) => each.scopeId === scopeId && each.thread.id === thread.id) ?? null;
  const labelOf = (agentId: string) => labelOfId(agents, agentId);
  const where = [
    scopeName,
    store.registerLabel(thread.register),
    ...(waiting == null ? [] : [waitText(waiting, labelOf)]),
    ...(cascade?.resolvedWhileParked === true ? ["resolved while parked, its parked changes dropped"] : []),
  ]
    .filter((part) => part != null)
    .join(" · ");
  const context = (
    <Typography variant="caption" color="text.secondary" sx={{ whiteSpace: "nowrap" }}>
      {where}
    </Typography>
  );
  return (
    <InModule store={store} scopeId={scopeId} onLeave={onGo}>
      {thread.resolution == null ? (
        <ThreadRow
          register={thread.register}
          place={place}
          moduleName={scopeName}
          who={waiting?.holder == null ? undefined : `“${labelOf(waiting.holder.agentId)}” has it`}
          context={context}
          actions={waiting == null ? null : <WaitActions waiting={waiting} />}
          onOpenOwnerHere={openHere}
        />
      ) : (
        <ThreadCard thread={thread} moduleName={scopeName} footer={context} onOpenOwnerHere={openHere} />
      )}
      {anchor != null && (
        <ThreadView
          register={thread.register}
          place={place}
          form="overlay"
          anchor={anchor}
          editable
          autoFocus
          focusMessage={null}
          onMessageFocused={() => {}}
          onShow={() => {}}
          title={`${scopeName == null ? "" : `${scopeName}: `}Thread on ${on}`}
          onGoTo={() => {
            setAnchor(null);
            onGo();
            requestPlace({ scopeId, register: thread.register, unitId: place }, { leavePreview: true, message: { threadId: thread.id, index: Math.max(0, thread.messages.length - 1) } });
          }}
          onClose={() => setAnchor(null)}
        />
      )}
    </InModule>
  );
});

/**
 * The open threads of a module or the product level: each thread opened in
 * it, and each open thread of another place whose cascade's Hold has a unit
 * in it, as a register lists a thread holding its units. In the order
 * threads are listed.
 */
export function useScopeOpenThreads(scopeId: string): ListedThread[] {
  const { holds } = useCascades().view;
  const here = useDelegation().scopeStore(scopeId);
  const own = useEveryThread().filter(({ thread }) => thread.resolution == null);
  const holding = new Set<string>();
  if (here != null) {
    for (const [unitId, holder] of Object.entries(holds)) {
      if (holder.scopeId !== scopeId && here.unitState(unitId) != null) holding.add(`${holder.scopeId} ${holder.threadId}`);
    }
  }
  return inListOrder(
    own.filter((listed) => listed.scopeId === scopeId || holding.has(listed.key)),
    ({ thread }) => thread,
  );
}

/**
 * How many threads are open in a module or the product level, as
 * `useScopeOpenThreads` counts them; it opens a list of them right there,
 * each row as the lists of threads show it. Nothing shows while none is open.
 */
export const ScopeOpenThreads = observer(function ScopeOpenThreads({ scopeId }: { scopeId: string }) {
  const listed = useScopeOpenThreads(scopeId);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  if (listed.length === 0 && anchor == null) return null;
  const count = `${listed.length} open ${listed.length === 1 ? "thread" : "threads"}`;
  return (
    <>
      <Chip size="small" variant="outlined" label={count} aria-label={`${count}. List them`} aria-haspopup="dialog" onClick={(event) => setAnchor(event.currentTarget)} />
      {/* A thread opens over it, so the focus may leave it. */}
      <Popover
        open={anchor != null}
        anchorEl={anchor}
        disableEnforceFocus
        onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: "bottom", horizontal: "left" }}
        slotProps={{ paper: { "aria-label": count, sx: { width: "min(640px, calc(100vw - 32px))", maxHeight: "min(60vh, 520px)", overflowY: "auto", p: 2 } } }}
      >
        <ItemPreviewProvider>
          {listed.length === 0 ? (
            <Typography variant="body2" color="text.secondary">
              No thread is open here.
            </Typography>
          ) : (
            <Stack spacing={0.75}>
              {listed.map((each) => (
                <Listed key={each.key} listed={each} onGo={() => setAnchor(null)} />
              ))}
            </Stack>
          )}
        </ItemPreviewProvider>
      </Popover>
    </>
  );
});

/**
 * All threads of the product level and every module in three lists, one shown at a time, switched
 * with a button per list that counts its threads: those waiting for the
 * spec owner, those an agent has, and the resolved. It opens on those
 * waiting for the spec owner.
 */
const ThreadList = observer(function ThreadList({ onGo }: { /** The list is left, to show a thread where it is. */ onGo: () => void }) {
  const [group, setGroup] = useState<Group>("waiting");
  const grouped = useThreadGroups();
  const shown = grouped.get(group)!;
  return (
    <ItemPreviewProvider>
      {/* The switch stays put; only the list under it scrolls. */}
      <Stack spacing={1.5} sx={{ flexGrow: 1, minHeight: 0 }}>
        <ToggleButtonGroup
          exclusive
          size="small"
          value={group}
          aria-label="Threads"
          onChange={(_event, chosen: Group | null) => {
            if (chosen != null) setGroup(chosen);
          }}
          sx={{ alignSelf: "flex-start", flexShrink: 0 }}
        >
          {GROUPS.map(({ group: each, label }) => {
            const count = grouped.get(each)!.length;
            return (
              <ToggleButton key={each} value={each} sx={{ textTransform: "none", px: 1.5, py: 0.25 }}>
                <CountedLabel label={label} count={count} attention={each === "waiting" && count > 0 ? "waits for you" : null} />
              </ToggleButton>
            );
          })}
        </ToggleButtonGroup>
        <Box sx={{ flexGrow: 1, minHeight: 0, overflowY: "auto" }}>
          {shown.length === 0 ? (
            <Typography variant="body2" color="text.secondary">
              {GROUPS.find(({ group: each }) => each === group)!.empty}
            </Typography>
          ) : group === "resolved" ? (
            <Box sx={THREAD_GRID}>
              {shown.map((listed) => (
                <Listed key={listed.key} listed={listed} onGo={onGo} />
              ))}
            </Box>
          ) : (
            <Stack spacing={0.75}>
              {shown.map((listed) => (
                <Listed key={listed.key} listed={listed} onGo={onGo} />
              ))}
            </Stack>
          )}
        </Box>
      </Stack>
    </ItemPreviewProvider>
  );
});

export default ThreadList;
