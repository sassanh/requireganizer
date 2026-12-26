"use client";

import { SmartToy } from "@mui/icons-material";
import { Box, Button, Chip, Stack, ToggleButton, ToggleButtonGroup, Tooltip, Typography } from "@mui/material";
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

import { choicesFor } from "../choices";
import type { WaitingView } from "../host";
import { threadsWithWorkIn } from "../threadCounts";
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
export interface ListedThread {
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
 * over the list.
 */
const Listed = observer(function Listed({ listed, onOpenHere }: { listed: ListedThread; onOpenHere: (chip: HTMLElement) => void }) {
  const { view } = useDelegation();
  const agents = useAgents().view.agents;
  const { thread, place, scopeId, scopeName, store } = listed;
  const cascade = useCascade({ scopeId, threadId: thread.id });
  const waiting = view.waiting.find((each) => each.scopeId === scopeId && each.thread.id === thread.id) ?? null;
  const labelOf = (agentId: string) => labelOfId(agents, agentId);
  const where = [
    store.workflow.registerPlaceLabel(thread.register, scopeName),
    ...(waiting == null ? [] : [waitText(waiting, labelOf)]),
    ...(cascade?.resolvedWhileParked === true ? ["resolved while parked, its parked changes dropped"] : []),
  ].join(" · ");
  const context = (
    <Typography variant="caption" color="text.secondary" sx={{ whiteSpace: "nowrap" }}>
      {where}
    </Typography>
  );
  return (
    <InModule store={store} scopeId={scopeId}>
      {thread.resolution == null ? (
        <ThreadRow
          register={thread.register}
          place={place}
          moduleName={scopeName}
          who={waiting?.holder == null ? undefined : `“${labelOf(waiting.holder.agentId)}” has it`}
          context={context}
          actions={waiting == null ? null : <WaitActions waiting={waiting} />}
          onOpenOwnerHere={onOpenHere}
        />
      ) : (
        <ThreadCard thread={thread} moduleName={scopeName} footer={context} onOpenOwnerHere={onOpenHere} />
      )}
    </InModule>
  );
});

/** A thread opened over a list of threads, by what names it in every list, with where on the page it opened and whether it was resolved then. */
interface OpenedThread {
  key: string;
  scopeId: string;
  threadId: string;
  anchor: HTMLElement;
  resolved: boolean;
}

/** The thread opened over a list, as its own module holds it now, whatever list it is in, with a way to go to where it is. */
const OpenedOverList = observer(function OpenedOverList({ opened, thread, store, onClose }: { opened: OpenedThread; thread: Thread; store: Store; onClose: () => void }) {
  const { scopes } = useDelegation();
  const { scopeId } = opened;
  const scopeName = scopes.find(({ id }) => id === scopeId)?.name ?? null;
  const place = threadPlace(thread);
  const on = thread.unitId == null ? store.registerLabel(thread.register) : thread.removedUnit != null ? `${thread.removedUnit.name} (removed)` : store.unitLabel(thread.unitId);
  return (
    <InModule store={store} scopeId={scopeId}>
      <ThreadView
        register={thread.register}
        place={place}
        form="overlay"
        anchor={opened.anchor}
        editable
        autoFocus
        focusMessage={null}
        onMessageFocused={() => {}}
        onShow={() => {}}
        title={`${scopeName == null ? "" : `${scopeName}: `}Thread on ${on}`}
        onGoTo={() => {
          requestPlace({ scopeId, register: thread.register, unitId: place }, { leavePreview: true, message: { threadId: thread.id, index: Math.max(0, thread.messages.length - 1) } });
        }}
        onClose={onClose}
      />
    </InModule>
  );
});

/** Every open thread of the product level and every module, in the order threads are listed. */
function useEveryOpenThread(): ListedThread[] {
  return inListOrder(
    useEveryThread().filter(({ thread }) => thread.resolution == null),
    ({ thread }) => thread,
  );
}

/** The open threads of a module or the product level, as `threadsWithWorkIn` finds them, in the order threads are listed. */
export function useScopeOpenThreads(scopeId: string): ListedThread[] {
  const { holds } = useCascades().view;
  const here = useDelegation().scopeStore(scopeId);
  return threadsWithWorkIn(scopeId, useEveryOpenThread(), holds, (unitId) => here != null && here.unitState(unitId) != null);
}

/** A group of a list of threads, with what it says while it holds none. */
export interface ThreadGroup {
  id: string;
  label: string;
  empty: string;
  threads: ListedThread[];
}

/**
 * The open threads of an agent in two groups, a thread in both where both
 * hold: those it works on, being on their lists of workers or having them now
 * for anything but a review; and those it reviews, having them now for a
 * review or having given their latest Review answer. Each in the order
 * threads are listed.
 */
export function useAgentThreadGroups(agentId: string): ThreadGroup[] {
  const { view } = useDelegation();
  const { cascades } = useCascades().view;
  const asked = new Map(view.waiting.flatMap(({ scopeId, thread, holder, ask }) => (holder?.agentId === agentId ? [[threadKey({ scopeId, threadId: thread.id }), ask.kind]] : [])));
  const latestAnswer = new Map(cascades.map((cascade) => [threadKey(cascade), cascade.reviewAnswers.at(-1)]));
  const works: ListedThread[] = [];
  const reviews: ListedThread[] = [];
  for (const listed of useEveryOpenThread()) {
    const { scopeId, thread } = listed;
    const key = threadKey({ scopeId, threadId: thread.id });
    const has = asked.get(key);
    const answerer = thread.messages.find(({ id }) => id === latestAnswer.get(key))?.author;
    if (view.workers[key]?.includes(agentId) === true || (has != null && has !== "review")) works.push(listed);
    if (has === "review" || (answerer?.kind === "agent" && answerer.agentId === agentId)) reviews.push(listed);
  }
  return [
    { id: "works", label: "Works on", empty: "It works on no thread.", threads: works },
    { id: "reviews", label: "Reviews", empty: "It reviews no thread.", threads: reviews },
  ];
}

/**
 * Threads as every list of them shows them: the open as rows, those waiting
 * for the spec owner first, each marked in the attention color by its own
 * edge; the resolved as cards in a grid. For none, what `empty` says. A
 * thread opened from its row stays open over the list wherever it moves, to
 * another list too.
 */
export const ListedThreads = observer(function ListedThreads({ threads, empty }: { threads: readonly ListedThread[]; empty: string }) {
  const waitsForSpecOwner = useWaitsForSpecOwner();
  const { scopeStore } = useDelegation();
  const [opened, setOpened] = useState<OpenedThread | null>(null);
  const store = opened == null ? null : scopeStore(opened.scopeId);
  const thread = store?.threads.find(({ id }) => id === opened?.threadId);
  // Resolving the thread closes it, and so does its going away.
  if (opened != null && (thread == null || (thread.resolution != null && !opened.resolved))) setOpened(null);
  const entry = (listed: ListedThread) => (
    <Listed
      key={listed.key}
      listed={listed}
      onOpenHere={(anchor) => setOpened(opened?.key === listed.key ? null : { key: listed.key, scopeId: listed.scopeId, threadId: listed.thread.id, anchor, resolved: listed.thread.resolution != null })}
    />
  );
  return (
    <>
      {threads.length === 0 ? (
        <Typography variant="body2" color="text.secondary">
          {empty}
        </Typography>
      ) : threads.every(({ thread: each }) => each.resolution != null) ? (
        <Box sx={THREAD_GRID}>{threads.map(entry)}</Box>
      ) : (
        <Stack spacing={0.75}>
          {threads.filter(({ thread: each }) => waitsForSpecOwner(each)).map(entry)}
          {threads.filter(({ thread: each }) => !waitsForSpecOwner(each)).map(entry)}
        </Stack>
      )}
      {opened != null && store != null && thread != null && <OpenedOverList key={opened.key} opened={opened} thread={thread} store={store} onClose={() => setOpened(null)} />}
    </>
  );
});

/**
 * Threads in groups, one shown at a time, switched with a button per group
 * that counts its threads, with a dot in the attention color while one of
 * them waits for the spec owner. It opens on the group `first` names, and
 * only the spec owner switches it: a group that empties stays shown.
 */
export const GroupedThreads = observer(function GroupedThreads({ groups, first }: { groups: readonly ThreadGroup[]; first: string }) {
  const waitsForSpecOwner = useWaitsForSpecOwner();
  const [chosen, setChosen] = useState(first);
  const shown = groups.find(({ id }) => id === chosen)!;
  return (
    // The switch stays put; only the list under it scrolls.
    <Stack spacing={1.5} sx={{ flexGrow: 1, minHeight: 0 }}>
      <ToggleButtonGroup
        exclusive
        size="small"
        value={chosen}
        aria-label="Threads"
        onChange={(_event, id: string | null) => {
          if (id != null) setChosen(id);
        }}
        sx={{ alignSelf: "flex-start", flexShrink: 0 }}
      >
        {groups.map(({ id, label, threads }) => (
          <ToggleButton key={id} value={id} sx={{ textTransform: "none", px: 1.5, py: 0.25 }}>
            <CountedLabel label={label} count={threads.length} attention={threads.some(({ thread }) => waitsForSpecOwner(thread)) ? "waits for you" : null} />
          </ToggleButton>
        ))}
      </ToggleButtonGroup>
      <Box sx={{ flexGrow: 1, minHeight: 0, overflowY: "auto" }}>
        <ListedThreads threads={shown.threads} empty={shown.empty} />
      </Box>
    </Stack>
  );
});

/**
 * All threads of the product level and every module in three groups: those
 * waiting for the spec owner, on which it opens, those an agent has, and the
 * resolved.
 */
const ThreadList = observer(function ThreadList() {
  const grouped = useThreadGroups();
  return (
    <ItemPreviewProvider>
      <GroupedThreads groups={GROUPS.map(({ group, label, empty }) => ({ id: group, label, empty, threads: grouped.get(group)! }))} first="waiting" />
    </ItemPreviewProvider>
  );
});

export default ThreadList;
