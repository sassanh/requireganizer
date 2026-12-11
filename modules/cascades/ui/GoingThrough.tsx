"use client";

import { Alert, Box, Button, Chip, Divider, Paper, Stack, TextField, Typography } from "@mui/material";
import { observer } from "mobx-react-lite";
import { createContext, useContext, useEffect, useMemo, useState } from "react";

import { labelOfId } from "agents";
import { useAgents } from "agents/ui";
import InModule from "components/InModule";
import { isEditableTarget } from "hooks/shortcuts";
import { howLongAgo } from "lib/elapsed";
import { getUserFacingErrorMessage } from "lib/errors";
import { requestPlace } from "lib/placeRequests";
import type { Store } from "store";
import { authorLabel, parseUnitId, REMOVED_ITEM } from "workflow";
import { ItemPreviewProvider, WrittenText } from "workflow/ui";

import type { ThreadPlace } from "../record";
import type { CascadeReasons, CascadeView, ItemChangesView, NoteView } from "../view";
import { type CascadesPageValue, useCascades } from "./context";

/** The attribute marking a message of the thread shown while going through, so a change can lead to its reply. */
const MESSAGE_ATTRIBUTE = "data-going-through-message";

/** The thread whose cascade the spec owner goes through, if any, and the ways to start and end going through it. */
export interface GoingThroughValue {
  place: ThreadPlace | null;
  start(place: ThreadPlace): void;
  end(): void;
}

export const goingThroughContext = createContext<GoingThroughValue>({ place: null, start: () => {}, end: () => {} });

export const useGoingThrough = (): GoingThroughValue => useContext(goingThroughContext);

/** One group of a cascade the spec owner goes through unit by unit, with its units in the order the spec shows them. */
interface Group {
  id: string;
  label: string;
  unitIds: string[];
}

/** Every unit of the open project, ranked in the order the page shows them: module by module, register by register, unit by unit. */
function rankOfUnits(scopeIds: readonly string[], scopeStore: CascadesPageValue["scopeStore"]): Map<string, number> {
  const rank = new Map<string, number>();
  for (const id of scopeIds) {
    const store = scopeStore(id);
    if (store == null) continue;
    for (const register of store.workflow.registerIds) for (const { unitId } of store.unitsInShownOrder(register)) if (!rank.has(unitId)) rank.set(unitId, rank.size);
  }
  return rank;
}

/** The groups of a cascade: the items changed for its thread, every unit it holds, the units with an open finding, those with an open choice, each open pointer with its text, the units it proposes, and all of them; none for a group that holds nothing. */
function groupsOf(work: CascadeView, held: readonly string[], rank: ReadonlyMap<string, number>): Group[] {
  const ordered = (unitIds: Iterable<string>) => [...new Set(unitIds)].sort((left, right) => (rank.get(left) ?? Infinity) - (rank.get(right) ?? Infinity));
  const noted = (kind: "finding" | "choice") => work.notes.flatMap(({ body }) => (body.kind === kind ? [body.unitId] : []));
  const pointers = work.notes.filter((note): note is NoteView & { body: { kind: "pointer" } } => note.body.kind === "pointer");
  const groups: Group[] = [
    { id: "changed", label: "Changed", unitIds: ordered(work.changed) },
    { id: "held", label: "Held", unitIds: ordered(held) },
    { id: "findings", label: "Findings", unitIds: ordered(noted("finding")) },
    { id: "choices", label: "Choices", unitIds: ordered(noted("choice")) },
    ...pointers.map((note) => ({ id: `pointer:${note.id}`, label: note.body.text, unitIds: ordered(note.body.places.map(({ unitId }) => unitId)) })),
    { id: "proposed", label: "Proposed", unitIds: ordered(work.proposed.map(({ unitId }) => unitId)) },
  ];
  const all = { id: "all", label: "All", unitIds: ordered(groups.flatMap(({ unitIds }) => unitIds)) };
  return [...groups, all].filter(({ unitIds }) => unitIds.length > 0);
}

/** The module or the product level holding a unit, and its register there; null for a unit no longer there. */
function whereIs(cascades: CascadesPageValue, unitId: string): { scopeId: string; register: string; store: Store } | null {
  for (const { id } of cascades.scopes) {
    const store = cascades.scopeStore(id);
    const register = store?.unitState(unitId)?.register;
    if (store != null && register != null) return { scopeId: id, register, store };
  }
  return null;
}

/** An item changed for the thread: what it was before the cascade's change, what it is now, and each change, by an agent or the spec owner, when, and a way to open its reply. */
function ChangesOn({ store, item, openReply }: { store: Store; item: ItemChangesView; openReply: (messageId: string) => void }) {
  const agents = useAgents().view.agents;
  const now = store.findLinked(item.itemId)?.version ?? null;
  const shown = (content: Parameters<Store["shownText"]>[1]) => (store.workflow.isKind(item.kind) ? store.shownText(item.kind, content) : "");
  return (
    <Stack spacing={0.5}>
      <Typography variant="subtitle2">{item.before == null ? "Added for the thread" : now == null || now.removed ? "Removed for the thread" : "Changed for the thread"}</Typography>
      {item.before != null && (
        <>
          <Typography variant="caption" color="text.secondary">Before</Typography>
          <WrittenText text={shown(item.before.content)} />
        </>
      )}
      {now != null && !now.removed && item.before != null && <Typography variant="caption" color="text.secondary">Now</Typography>}
      {now != null && !now.removed && item.before != null && <WrittenText text={shown(now.content)} />}
      {item.changes.map((change, index) => (
        <Stack key={index} direction="row" sx={{ alignItems: "center", gap: 1, flexWrap: "wrap" }}>
          <Typography variant="caption" color="text.secondary">
            By {change.by.kind === "agent" ? `“${labelOfId(agents, change.by.agentId)}”` : "you"} · {howLongAgo(change.at)}
          </Typography>
          {change.replyId != null && (
            <Button size="small" onClick={() => openReply(change.replyId!)}>
              Open the reply
            </Button>
          )}
        </Stack>
      ))}
    </Stack>
  );
}

/**
 * Why a unit is in a cascade: its changes; for a unit the cascade holds
 * without changing it, the items it changed through which it holds the
 * unit; each open finding and choice on it; each open pointer naming it;
 * and whether it is proposed.
 */
const OnUnit = observer(function OnUnit({ work, unitId, changes, through, openReply }: { work: CascadeView; unitId: string; changes: readonly ItemChangesView[]; through: readonly string[]; openReply: (messageId: string) => void }) {
  const cascades = useCascades();
  const agents = useAgents().view.agents;
  const where = whereIs(cascades, unitId);
  const changed = changes.find(({ itemId }) => itemId === unitId);
  const nameOf = (itemId: string) => (where == null ? REMOVED_ITEM : (where.store.itemNameOf(itemId) ?? REMOVED_ITEM));
  const notes = work.notes.filter(({ body }) => (body.kind === "pointer" ? body.places.some((place) => place.unitId === unitId) : body.unitId === unitId));
  const proposed = work.proposed.find((unit) => unit.unitId === unitId);
  return (
    <Stack spacing={1}>
      <Typography variant="subtitle1">{where == null ? REMOVED_ITEM : where.store.unitLabel(unitId)}</Typography>
      {changed != null && where != null && <ChangesOn store={where.store} item={changed} openReply={openReply} />}
      {changed == null && through.length > 0 && <Typography variant="body2">Held, as it rests on what the thread changed: {through.map(nameOf).join(", ")}.</Typography>}
      {notes.map((note) => (
        <Alert key={note.id} severity={note.body.kind === "finding" ? "warning" : "info"} variant="outlined">
          <Typography variant="caption" sx={{ display: "block" }}>
            {note.body.kind === "finding" ? "Finding" : note.body.kind === "choice" ? "Yours to decide" : "Pointed to"} by “{labelOfId(agents, note.agentId)}”{note.ownWork ? ", on its own work" : ""}
            {note.recheck ? " · changed since: recheck" : ""}
          </Typography>
          <Typography variant="body2">{note.body.kind === "finding" ? note.body.how : note.body.kind === "choice" ? note.body.choice : note.body.text}</Typography>
          {note.body.kind === "finding" && (
            <Typography variant="caption" color="text.secondary">
              Rule: {note.body.rule}
            </Typography>
          )}
        </Alert>
      ))}
      {proposed != null && <Typography variant="body2">Proposed to be signed in one act{proposed.ownWork ? ", on its agent's own work" : ""}{proposed.signable ? "" : " · no longer signable as proposed"}.</Typography>}
    </Stack>
  );
});

/** The thread gone through, with every message, and a way to write in it, as another module gives it, while it is open. */
const ThreadShown = observer(function ThreadShown({ work }: { work: CascadeView }) {
  const cascades = useCascades();
  const agents = useAgents().view;
  const [text, setText] = useState("");
  const store = cascades.scopeStore(work.scopeId);
  const thread = store?.threads.find(({ id }) => id === work.threadId);
  if (store == null || thread == null) return null;
  return (
    <Stack spacing={1}>
      {thread.messages.map((message) => (
        <Box key={message.id} {...{ [MESSAGE_ATTRIBUTE]: message.id }}>
          <Typography variant="caption" color="text.secondary">
            {authorLabel(message.author, (agentId) => labelOfId(agents.agents, agentId))}
            {message.at == null ? "" : ` · ${howLongAgo(message.at)}`}
          </Typography>
          <WrittenText text={message.text} />
        </Box>
      ))}
      {thread.resolution == null && work.parked == null && cascades.sendInThread != null && (
        <Stack direction="row" sx={{ gap: 1, alignItems: "flex-start" }}>
          <TextField size="small" fullWidth multiline maxRows={6} label="Message" value={text} onChange={(event) => setText(event.target.value)} />
          {cascades.sendInThread({ place: { scopeId: work.scopeId, threadId: work.threadId }, text, onSent: () => setText("") })}
        </Stack>
      )}
    </Stack>
  );
});

/**
 * Going through a cascade while the project is read-only: its groups, each
 * with how many units it holds; each unit of the chosen group in turn, in
 * the order the spec shows them, shown in its register with the focus on
 * it, with why it is in the cascade; and its thread, open to the spec
 * owner's messages, the only change the project takes meanwhile.
 */
export const GoingThroughPanel = observer(function GoingThroughPanel({ place }: { place: ThreadPlace }) {
  const cascades = useCascades();
  const { end } = useGoingThrough();
  const work = cascades.view.cascades.find(({ scopeId, threadId }) => scopeId === place.scopeId && threadId === place.threadId) ?? null;
  const scopeKey = cascades.scopes.map(({ id }) => id).join("\n");
  const { scopeStore } = cascades;
  const rank = useMemo(() => rankOfUnits(scopeKey.split("\n"), scopeStore), [scopeKey, scopeStore]);
  const held = Object.entries(cascades.view.holds).flatMap(([unitId, holder]) => (holder.scopeId === place.scopeId && holder.threadId === place.threadId ? [unitId] : []));
  const groups = work == null ? [] : groupsOf(work, held, rank);
  const [groupId, setGroupId] = useState<string | null>(null);
  const [index, setIndex] = useState(0);
  const [reasons, setReasons] = useState<CascadeReasons>({ changes: [], heldThrough: {} });
  const [problem, setProblem] = useState<string | null>(null);
  const group = groups.find(({ id }) => id === groupId) ?? groups[0] ?? null;
  const unitId = group?.unitIds[Math.min(index, group.unitIds.length - 1)] ?? null;
  const changeCount = work?.changed.length ?? 0;
  const messageCount = scopeStore(place.scopeId)?.threads.find(({ id }) => id === place.threadId)?.messages.length ?? 0;
  useEffect(() => {
    let current = true;
    cascades.client.readCascadeReasons(place.scopeId, place.threadId).then(
      (read) => {
        if (current) setReasons(read);
      },
      (error: unknown) => {
        if (current) setProblem(getUserFacingErrorMessage(error, "Why its units are in the cascade could not be read."));
      },
    );
    return () => {
      current = false;
    };
  }, [cascades.client, place.scopeId, place.threadId, changeCount, held.length, messageCount]);
  const where = unitId == null ? null : whereIs(cascades, unitId);
  const whereScopeId = where?.scopeId ?? null;
  const whereRegister = where?.register ?? null;
  useEffect(() => {
    if (unitId != null && whereScopeId != null && whereRegister != null) requestPlace({ scopeId: whereScopeId, register: whereRegister, unitId }, { leavePreview: true });
  }, [unitId, whereScopeId, whereRegister]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !isEditableTarget(event.target)) end();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [end]);
  if (work == null) return null;
  const store = cascades.scopeStore(work.scopeId);
  /** Show a reply of the thread, in the thread shown here. */
  const openReply = (messageId: string) => document.querySelector(`[${MESSAGE_ATTRIBUTE}="${messageId}"]`)?.scrollIntoView({ block: "nearest" });
  const go = (step: number) => {
    if (group == null) return;
    setIndex((Math.min(index, group.unitIds.length - 1) + step + group.unitIds.length) % group.unitIds.length);
  };
  const panel = (
    <Paper elevation={8} sx={{ position: "fixed", left: 16, right: 16, bottom: 16, maxHeight: "45vh", overflowY: "auto", p: 2, zIndex: (theme) => theme.zIndex.drawer + 1 }} aria-label="Going through the cascade">
      <Stack spacing={1.5}>
        <Stack direction="row" sx={{ alignItems: "center", gap: 1, flexWrap: "wrap" }}>
          <Typography variant="subtitle1" sx={{ flexGrow: 1 }}>
            Going through the cascade of the thread on {store == null ? "a removed register" : store.registerLabel(work.register)} · read-only but for messages in its thread
          </Typography>
          <Button size="small" onClick={end}>
            End
          </Button>
        </Stack>
        {problem != null && <Alert severity="error">{problem}</Alert>}
        <Stack direction="row" sx={{ gap: 0.5, flexWrap: "wrap" }}>
          {groups.map((each) => (
            <Chip
              key={each.id}
              size="small"
              label={`${each.label} · ${each.unitIds.length}`}
              variant={group?.id === each.id ? "filled" : "outlined"}
              onClick={() => {
                setGroupId(each.id);
                setIndex(0);
              }}
            />
          ))}
        </Stack>
        {group != null && unitId != null && (
          <>
            <Stack direction="row" sx={{ alignItems: "center", gap: 1 }}>
              <Button size="small" onClick={() => go(-1)}>
                Previous
              </Button>
              <Typography variant="body2">
                {Math.min(index, group.unitIds.length - 1) + 1} of {group.unitIds.length}
              </Typography>
              <Button size="small" onClick={() => go(1)}>
                Next
              </Button>
            </Stack>
            <OnUnit work={work} unitId={unitId} changes={reasons.changes.filter(({ itemId }) => itemId === parseUnitId(unitId).itemId)} through={reasons.heldThrough[unitId] ?? []} openReply={openReply} />
          </>
        )}
        <Divider />
        <ThreadShown work={work} />
      </Stack>
    </Paper>
  );
  // The panel shows units and messages away from the register view, so they read their mentions in the thread's module or product level, with previews of their own.
  return store == null ? panel : (
    <InModule store={store} scopeId={work.scopeId}>
      <ItemPreviewProvider>{panel}</ItemPreviewProvider>
    </InModule>
  );
});
