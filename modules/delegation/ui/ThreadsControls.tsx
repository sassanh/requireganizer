"use client";

import { Forum } from "@mui/icons-material";
import { Box, Divider, IconButton, MenuItem, Popover, Stack, TextField, Typography } from "@mui/material";
import { observer } from "mobx-react-lite";
import { useEffect, useMemo, useRef, useState } from "react";

import { ActionTooltip } from "actions/ActionHint";
import { agentLabel } from "agents";
import { useAgents } from "agents/ui";
import { attempt } from "components/notices";
import { isEditableTarget, isOverlayTarget, type ShortcutBinding, SHOWS_PROJECT, useShortcut } from "hooks/shortcuts";
import { LeaveProvider, useKeptFocus, useLeaving } from "workflow/ui";

import { availableForEveryThread } from "../availability";
import { availableCount } from "../choices";
import type { Concerned, ConfirmationRequest } from "../client";
import Confirmation from "./Confirmation";
import { useDelegation } from "./context";
import { threadsShortcut } from "./shortcuts";
import { COUNTS_EXPAND, countText, ThreadCounts } from "./ThreadCount";
import ThreadList, { useThreadGroups } from "./ThreadList";

/** In the agents dialog's tab of its own: the agent of the product level and of each module, set, changed and cleared by the spec owner, one row each. */
export const ScopeAgentsTab = observer(function ScopeAgentsTab() {
  const { client, view, scopes } = useDelegation();
  const agents = useAgents().view.agents;
  const choosable = agents.filter(availableForEveryThread);
  return (
    <Stack spacing={2}>
      <Typography variant="body2" color="text.secondary">
        The agent offered first when you assign one of its threads.
      </Typography>
      <Stack divider={<Divider flexItem />}>
        {scopes.map((scope) => (
          <Stack key={scope.id} direction="row" sx={{ alignItems: "center", gap: 2, py: 1 }}>
            <Typography variant="body1" sx={{ flexGrow: 1, minWidth: 0 }} noWrap>
              {scope.name ?? "The module"}
            </Typography>
            <TextField
              select
              size="small"
              aria-label={`Agent of ${scope.name ?? "the module"}`}
              value={view.scopeAgents[scope.id] ?? ""}
              onChange={(event) => attempt(() => client.setScopeAgent(scope.id, event.target.value === "" ? null : event.target.value), "The agent could not be set.")}
              sx={{ width: 240, flexShrink: 0 }}
              slotProps={{ select: { displayEmpty: true } }}
            >
              <MenuItem value="">No agent</MenuItem>
              {choosable.map((agent) => (
                <MenuItem key={agent.id} value={agent.id}>
                  {agentLabel(agent)}
                </MenuItem>
              ))}
            </TextField>
          </Stack>
        ))}
      </Stack>
    </Stack>
  );
});

/** In an agent's info box: the names of the product level and the modules it is the agent of; nothing for none. */
export const AgentScopes = observer(function AgentScopes({ agentId }: { agentId: string }) {
  const { view, scopes } = useDelegation();
  const names = scopes.filter(({ id }) => view.scopeAgents[id] === agentId).map(({ name }) => name ?? "The module");
  if (names.length === 0) return null;
  return (
    <Stack>
      <Typography variant="caption" color="text.secondary">
        Agent of
      </Typography>
      <Typography variant="body2">{names.join(", ")}</Typography>
    </Stack>
  );
});

/** How many agents are available for every thread, as the agents button's badge counts them. */
export function useAvailableAgents(): number {
  return availableCount(useAgents().view);
}

/**
 * Every thread of the product level and every module, dropped down from its top-bar button or
 * opened with its key, in three lists. Its badge is a thread badge for the whole project: how
 * many threads wait for the spec owner and how many are open.
 */
const ThreadsControls = observer(function ThreadsControls() {
  const [open, setOpen] = useState(false);
  const leave = useLeaving(() => setOpen(false));
  const keptFocus = useKeptFocus();
  const anchor = useRef<HTMLButtonElement>(null);
  const groups = useThreadGroups();
  const forYou = groups.get("waiting")!.length;
  const openCount = forYou + groups.get("agent")!.length;
  const counts = countText(forYou, openCount);
  const binding = useMemo<ShortcutBinding>(
    () => ({ id: "open-threads", ...threadsShortcut, when: (event) => !isEditableTarget(event.target) && !isOverlayTarget(event.target), action: () => setOpen(true) }),
    [],
  );
  useShortcut(binding);
  return (
    <>
      <ActionTooltip name="Threads" shortcut={threadsShortcut}>
        <IconButton
          ref={anchor}
          aria-label={counts === "" ? "Threads" : `Threads: ${counts}`}
          onClick={() => setOpen(true)}
          sx={COUNTS_EXPAND}
        >
          <Box component="span" sx={{ position: "relative", display: "inline-flex" }}>
            <Forum />
            {/* At the icon's top right corner, as a badge sits, leaving most of the icon in sight; its words slide out to the right. */}
            <Box component="span" sx={{ position: "absolute", top: -8, left: "calc(100% - 10px)", display: "inline-flex", zIndex: 1 }}>
              <ThreadCounts waiting={forYou} open={openCount} />
            </Box>
          </Box>
        </IconButton>
      </ActionTooltip>
      {/* A fixed size, so switching lists never resizes it. */}
      {/* Hung from the window's right edge, just below the top bar, so it sits aside rather than over the middle of the page. */}
      {/* A thread opens over it, so the focus may leave it. */}
      <Popover
        open={open}
        disableEnforceFocus
        onClose={() => setOpen(false)}
        anchorReference="anchorPosition"
        anchorPosition={{ top: anchor.current?.getBoundingClientRect().bottom ?? 64, left: typeof window === "undefined" ? 0 : window.innerWidth - 8 }}
        transformOrigin={{ vertical: "top", horizontal: "right" }}
        slotProps={{ paper: { ...SHOWS_PROJECT, ref: keptFocus, role: "dialog", "aria-label": "Threads", sx: { width: "min(760px, calc(100vw - 32px))", height: "min(70vh, 640px)", display: "flex", flexDirection: "column", p: 2 } } }}
      >
        <Stack spacing={1.5} sx={{ flexGrow: 1, minHeight: 0 }}>
          <LeaveProvider value={leave}>
            <ThreadList />
          </LeaveProvider>
        </Stack>
      </Popover>
    </>
  );
});

export default ThreadsControls;

/**
 * Asks the spec owner, before an action they take that concerns threads
 * agents have or may be a mistake, whether to give it up or carry it out.
 * The list follows the threads live: one no agent has any more drops out.
 */
export function ConfirmationHost() {
  const { client, view } = useDelegation();
  /** The question shown, and what the action it asks about concerns now. */
  const [asked, setAsked] = useState<{ request: ConfirmationRequest; answer: (keys: string[] | null) => void; now: Concerned } | null>(null);
  useEffect(() => {
    /** Gives up the question asked last, while it has no answer. */
    let giveUp: (() => void) | null = null;
    // A question another one takes the place of is given up, and each is followed until it has its answer.
    client.setConfirmer((request) => {
      giveUp?.();
      const stop = request.follow?.((now) => setAsked((shown) => (shown?.request === request ? { ...shown, now } : shown)));
      return new Promise<string[] | null>((answer) => {
        giveUp = () => answer(null);
        setAsked({ request, answer, now: request });
      }).finally(stop);
    });
    return () => {
      giveUp?.();
      client.setConfirmer(null);
    };
  }, [client]);
  if (asked == null) return null;
  const { threads, notes } = asked.now;
  const keys = threads.map(({ key }) => key);
  const finish = (confirmed: string[] | null) => {
    asked.answer(confirmed);
    setAsked(null);
  };
  return (
    <Confirmation
      action={asked.request.action}
      threads={view.waiting.filter(({ key }) => keys.includes(key))}
      asksToStop={asked.request.threads.length > 0 || threads.length > 0}
      freezing={threads.flatMap(({ key, freezes }) => (freezes ? [key] : []))}
      notes={notes}
      onGiveUp={() => finish(null)}
      onCarryOut={finish}
    />
  );
}
