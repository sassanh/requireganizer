"use client";

import { Forum } from "@mui/icons-material";
import { Alert, Box, Button, Chip, IconButton, Paper, Stack, Tooltip, Typography, useTheme } from "@mui/material";
import { reaction } from "mobx";
import { observer } from "mobx-react-lite";
import { usePathname } from "next/navigation";
import { createContext, Fragment, type ReactNode, useContext, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { labelOfId } from "agents";
import { useAgents } from "agents/ui";
import InModule from "components/InModule";
import type { FocusPlace } from "history";
import { isEditableTarget, type ShortcutBinding, useShortcut } from "hooks/shortcuts";
import { howLongAgo } from "lib/elapsed";
import { getUserFacingErrorMessage } from "lib/errors";
import { requestPlace } from "lib/placeRequests";
import { autoScrollBehavior } from "lib/scroll";
import { useProject } from "projectContext";
import type { Store } from "store";
import { NotApprovedReason, parseUnitId, REMOVED_ITEM, threadPlace, unitInPlaceOf, type UnitState } from "workflow";
import { ItemPreviewProvider, messageToGoTo, ThreadView, useThreadDock, WrittenText } from "workflow/ui";

import { isParked } from "../cascade";
import { frontLabel, unitPlace } from "../namedScopes";
import type { ThreadPlace } from "../record";
import type { CascadeReasons, CascadeView, ItemChangesView, NoteView } from "../view";
import { CascadeNote } from "./AgentNote";
import { type CascadesPageValue, useCascade, useCascades } from "./context";

/** The thread whose cascade the spec owner goes through, if any, the group of it gone through, and the ways to start and end going through it and to choose a group. */
export interface GoingThroughValue {
  place: ThreadPlace | null;
  /** The group gone through, by its id; null for the first one. */
  groupId: string | null;
  /** Starts going through the cascade of the thread at `place`, at the group `groupId`, or the first one for none, on its first unit `at` names, or its first unit for none. */
  start(place: ThreadPlace, groupId?: string, at?: StartPlace): void;
  chooseGroup(groupId: string): void;
  /** While going through, choose the group `groupId` and go to its first unit `at` names. */
  goTo(groupId: string, at: StartPlace): void;
  /** While going through, go to a unit of the group. */
  show(unitId: string): void;
  /** End going through, back to where it started. */
  end(): void;
  /** End going through, staying where the page is, such as to go elsewhere next. */
  exit(): void;
}

/** A register of a module or of the product level, by the module's or the product level's id. */
export interface RegisterPlace {
  scopeId: string;
  register: string;
}

/** Where in a group going through it starts: at its first unit in a register, or at the first of some units of it. */
export type StartPlace = RegisterPlace | { unitIds: readonly string[] };

/** The unit of a group going through it shows; another one each time the spec owner is sent to a unit, if only to the same again. */
export interface UnitShown {
  unitId: string;
}

export const goingThroughContext = createContext<GoingThroughValue>({ place: null, groupId: null, start: () => {}, chooseGroup: () => {}, goTo: () => {}, show: () => {}, end: () => {}, exit: () => {} });

export const useGoingThrough = (): GoingThroughValue => useContext(goingThroughContext);

/** A cascade the spec owner chose to go through. */
export interface ChosenCascade {
  projectId: string | null;
  /** The page it was chosen on, by its path. */
  page: string | null;
  place: ThreadPlace;
  /** Where the focus was then. */
  from: FocusPlace | null;
  /** The group chosen, by its id; null for the first one. */
  groupId: string | null;
  /** The unit it shows, as `unitShownAt` gives it; until the group shows, where in it to start, null for its first unit. */
  at: UnitShown | StartPlace | null;
  /** The group gone through as it was last shown, kept in place until another is chosen. */
  kept: Group | null;
}

/**
 * Whether the cascade chosen is still there to go through: its thread is
 * open and not parked, in the project now. A preview, or the project while
 * it opens again, such as once its host restarted, says nothing of that, so
 * it goes on until the page shows the project now. Leaving the project's
 * page, or opening another project on it, ends it.
 */
export function useStillThere(chosen: ChosenCascade | null): boolean {
  const { scopeStore } = useCascades();
  const { status, activeProject, preview } = useProject();
  const page = usePathname();
  if (chosen == null || page !== chosen.page) return false;
  if (status !== "ready" || preview != null) return true;
  const thread = scopeStore(chosen.place.scopeId)?.threads.find(({ id }) => id === chosen.place.threadId);
  return activeProject?.id === chosen.projectId && thread != null && thread.resolution == null && !isParked(thread);
}

/** What going through a cascade reads of it. */
type WorkGoneThrough = Pick<CascadeView, "changed" | "notes" | "proposed" | "waiting" | "toSign" | "blocked">;

/** The work of a cascade left with nothing, of which the host gives no view, such as once its only change was undone. */
const NO_WORK: WorkGoneThrough = { changed: [], notes: [], proposed: [], waiting: [], toSign: [], blocked: [] };

/** One group of a cascade the spec owner goes through unit by unit, with its units in the order the spec shows them. */
export interface Group {
  id: string;
  label: string;
  /** The row the panel shows it in: the cascade's units, those with an open finding or choice, or an open pointer's. */
  section: Section;
  unitIds: string[];
}

/** The rows of groups the panel shows, each named. */
const SECTIONS = [
  { section: "units", label: "Units" },
  { section: "open", label: "Open" },
  { section: "pointers", label: "Pointers" },
] as const;
type Section = (typeof SECTIONS)[number]["section"];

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

/** The id of the group of a cascade's pointer, by the pointer's note's id. */
export function pointerGroupId(noteId: string): string {
  return `pointer:${noteId}`;
}

/** The id of the group of the units of a cascade the spec owner can sign now. */
export const SIGNABLE_GROUP = "signable";

/** The id of the group of a cascade's units that were reviewed and that the spec owner can sign now. */
export const TO_SIGN_GROUP = "to-sign";

/** The id of the group of the items outside a cascade whose signatures it waits for. */
export const BLOCKING_GROUP = "blocking";

/** The id of the group of every unit of a cascade's other groups, but for the items outside it. */
export const ALL_GROUP = "all";

/** The groups of a cascade: the items changed for its thread, every unit it holds, those of them the spec owner can sign now, `signable`, those of these that were reviewed, the units with an open finding, those with an open choice, each open pointer with its text, the units it proposes, those it leaves out only because they rest on units with a finding or a choice, all of them, and, apart from these, the items outside it whose signatures it waits for; none for a group that holds nothing. */
function groupsOf(work: WorkGoneThrough, held: readonly string[], signable: readonly string[], rank: ReadonlyMap<string, number>): Group[] {
  const ordered = (unitIds: Iterable<string>) => [...new Set(unitIds)].sort((left, right) => (rank.get(left) ?? Infinity) - (rank.get(right) ?? Infinity));
  const noted = (kind: "finding" | "choice") => work.notes.flatMap(({ body }) => (body.kind === kind ? [body.unitId] : []));
  const pointers = work.notes.filter((note): note is NoteView & { body: { kind: "pointer" } } => note.body.kind === "pointer");
  const groups: Group[] = [
    { id: "changed", label: "Changed", section: "units", unitIds: ordered(work.changed) },
    { id: "held", label: "Held", section: "units", unitIds: ordered(held) },
    { id: SIGNABLE_GROUP, label: "Signable", section: "units", unitIds: ordered(signable) },
    { id: TO_SIGN_GROUP, label: "Ready to sign", section: "units", unitIds: ordered(work.toSign.flatMap(({ together, oneByOne }) => [...together, ...oneByOne])) },
    { id: "proposed", label: "Proposed", section: "units", unitIds: ordered(work.proposed.map(({ unitId }) => unitId)) },
    { id: "waiting", label: "Waiting", section: "units", unitIds: ordered(work.waiting.map(({ unitId }) => unitId)) },
    { id: "findings", label: "Findings", section: "open", unitIds: ordered(noted("finding")) },
    { id: "choices", label: "Choices", section: "open", unitIds: ordered(noted("choice")) },
    ...pointers.map((note): Group => ({ id: pointerGroupId(note.id), label: note.body.text, section: "pointers", unitIds: ordered(note.body.places.map(({ unitId }) => unitId)) })),
  ];
  const all: Group = { id: ALL_GROUP, label: "All", section: "units", unitIds: ordered(groups.flatMap(({ unitIds }) => unitIds)) };
  const blocking: Group = { id: BLOCKING_GROUP, label: "Blocking", section: "units", unitIds: ordered(work.blocked.flatMap(({ by }) => by)) };
  return [...groups, all, blocking].filter(({ unitIds }) => unitIds.length > 0);
}

/**
 * The groups of a cascade, with the group gone through, `kept`, keeping in
 * place each unit it has shown since the spec owner chose it: a unit the
 * cascade no longer counts in it, such as one signed meanwhile, stays where
 * it was among the others, in the order the spec shows them, and so does
 * the group once it would count none. Each unit that joins it meanwhile
 * takes its place in that order. Every other group is as the cascade gives
 * it; no kept group, null, leaves them all so. The Signable group keeps
 * none of its units in place: a unit leaves it once it is no longer
 * signable, such as once signed, and the group stays, holding only what is
 * signable now.
 */
export function withKept(groups: readonly Group[], kept: Group | null, rank: ReadonlyMap<string, number>): Group[] {
  if (kept == null) return [...groups];
  const now = groups.find(({ id }) => id === kept.id);
  const unitIds = kept.id === SIGNABLE_GROUP ? [...(now?.unitIds ?? [])] : [...new Set([...kept.unitIds, ...(now?.unitIds ?? [])])].sort((left, right) => (rank.get(left) ?? Infinity) - (rank.get(right) ?? Infinity));
  const shown: Group = { ...(now ?? kept), unitIds };
  if (now != null) return groups.map((each) => (each === now ? shown : each));
  // A group that would count none stays among the others: before the All group, or last.
  const all = groups.findIndex(({ id }) => id === ALL_GROUP);
  const at = kept.id === ALL_GROUP || all < 0 ? groups.length : all;
  return [...groups.slice(0, at), shown, ...groups.slice(at)];
}

/** Whether a unit is in a register of a module or of the product level. */
function isIn(cascades: CascadesPageValue, unitId: string, { scopeId, register }: RegisterPlace): boolean {
  const where = unitPlace(cascades, unitId);
  return where?.scopeId === scopeId && where.register === register;
}

/**
 * The unit of `group` going through it shows: the one it is at, while the
 * group has it or no other; once that left the group since it was `kept`,
 * the one now in its place; where it is only to start, the first unit there;
 * else the group's first. Null for a group without units.
 */
export function unitShownAt(cascades: CascadesPageValue, group: Group, { at, kept }: Pick<ChosenCascade, "at" | "kept">): UnitShown | null {
  const { unitIds } = group;
  const inGroup = (unitId: string) => unitIds.includes(unitId);
  if (at != null && "unitId" in at && (unitIds.length === 0 || inGroup(at.unitId))) return at;
  const isAt = (unitId: string) => {
    if (at == null || "unitId" in at) return false;
    return "unitIds" in at ? at.unitIds.includes(unitId) : isIn(cascades, unitId, at);
  };
  const named = at != null && "unitId" in at ? unitInPlaceOf(at.unitId, kept?.unitIds ?? [], inGroup) : unitIds.find(isAt);
  const unitId = named ?? unitIds[0];
  return unitId == null ? null : { unitId };
}

/** Whether two groups are the same group showing the same units in the same order; no group, null, is the same only as none. */
export function sameGroup(left: Group | null, right: Group | null): boolean {
  if (left == null || right == null) return left === right;
  return left.id === right.id && left.unitIds.length === right.unitIds.length && left.unitIds.every((unitId, at) => unitId === right.unitIds[at]);
}

/** The units the cascade of the thread at `place` holds. */
export function heldBy(holds: CascadesPageValue["view"]["holds"], place: ThreadPlace): string[] {
  return Object.entries(holds).flatMap(([unitId, holder]) => (holder.scopeId === place.scopeId && holder.threadId === place.threadId ? [unitId] : []));
}

/** Of the units of `heldKey`, one id a line, those signable now, each in its module or product level. */
function signableOf(cascades: CascadesPageValue, heldKey: string): string[] {
  return (heldKey === "" ? [] : heldKey.split("\n")).filter((unitId) => unitPlace(cascades, unitId)?.store.signable(unitId) === true);
}

/** The units the cascade of the thread at `place` holds that the spec owner can sign now, each signable in its module or product level. */
export function signableHeld(cascades: CascadesPageValue, place: ThreadPlace): string[] {
  return signableOf(cascades, heldBy(cascades.view.holds, place).join("\n"));
}

/** Whether the cascade of the thread at `place` can be gone through: the thread is open, and the cascade is not parked and holds a unit, has an open finding, choice or pointer, or proposes a unit. */
export function canGoThrough(cascades: CascadesPageValue, place: ThreadPlace): boolean {
  const cascade = cascades.view.cascades.find(({ scopeId, threadId }) => scopeId === place.scopeId && threadId === place.threadId);
  const thread = cascades.scopeStore(place.scopeId)?.threads.find(({ id }) => id === place.threadId);
  if (cascade == null || cascade.parked != null || thread == null || thread.resolution != null) return false;
  return cascade.notes.length > 0 || cascade.proposed.length > 0 || heldBy(cascades.view.holds, place).length > 0;
}

/** The group that going through the cascade of the thread at `place` from one register opens at: Signable while the spec owner can sign a unit of it there, else All while it has any unit there; null while it has none there or cannot be gone through. */
export function groupOpenedAt(cascades: CascadesPageValue, place: ThreadPlace, at: RegisterPlace): typeof SIGNABLE_GROUP | typeof ALL_GROUP | null {
  const work = cascades.view.cascades.find(({ scopeId, threadId }) => scopeId === place.scopeId && threadId === place.threadId);
  if (work == null || !canGoThrough(cascades, place)) return null;
  const held = heldBy(cascades.view.holds, place);
  if (signableOf(cascades, held.filter((unitId) => isIn(cascades, unitId, at)).join("\n")).length > 0) return SIGNABLE_GROUP;
  const all = groupsOf(work, held, [], new Map()).find(({ id }) => id === ALL_GROUP);
  return all?.unitIds.some((unitId) => isIn(cascades, unitId, at)) === true ? ALL_GROUP : null;
}

/**
 * Of the units a cascade holds, those the spec owner can sign now, as the
 * sign action offers it while going through the cascade: each signable in
 * its module or product level. The page reads it again each time any of
 * them becomes signable or stops being so, such as once signed or once
 * what it rests on is signed.
 */
export function useSignableNow(cascades: CascadesPageValue, held: readonly string[]): string[] {
  const heldKey = held.join("\n");
  const [, readAgain] = useState(0);
  useEffect(() => reaction(() => signableOf(cascades, heldKey).join("\n"), () => readAgain((count) => count + 1)), [cascades, heldKey]);
  return signableOf(cascades, heldKey);
}

/** The groups of the cascade of a thread, as `groupsOf` gives them, with the group gone through, `kept`, kept in place as `withKept` keeps it; none for no thread. */
export function useCascadeGroups(place: ThreadPlace | null, kept: Group | null = null): Group[] {
  const cascades = useCascades();
  const { scopeStore, view } = cascades;
  const scopeKey = cascades.scopes.map(({ id }) => id).join("\n");
  const rank = useMemo(() => rankOfUnits(scopeKey.split("\n"), scopeStore), [scopeKey, scopeStore]);
  const work = useCascade(place) ?? NO_WORK;
  const { holds } = view;
  const held = useMemo(() => (place == null ? [] : heldBy(holds, place)), [place, holds]);
  const signableKey = useSignableNow(cascades, held).join("\n");
  return useMemo(() => {
    if (place == null) return [];
    return withKept(groupsOf(work, held, signableKey === "" ? [] : signableKey.split("\n"), rank), kept, rank);
  }, [place, work, held, signableKey, rank, kept]);
}

/** The modules and the product level holding any of these units, by id. */
export function scopesHolding(cascades: CascadesPageValue, unitIds: readonly string[]): Set<string> {
  const stores = cascades.scopes.flatMap(({ id }) => {
    const store = cascades.scopeStore(id);
    return store == null ? [] : [{ id, store }];
  });
  return new Set(unitIds.flatMap((unitId) => stores.filter(({ store }) => store.unitState(unitId) != null).map(({ id }) => id)));
}

/** Scroll an element into view and mark it for a moment with a ring in `color`: around it, or, `inside`, within its edge, for one that fills what it scrolls in, which would cut the ring off. */
export function reveal(element: HTMLElement, color: string, { inside = false, behavior = autoScrollBehavior() }: { inside?: boolean; behavior?: ScrollBehavior } = {}): void {
  const ring = `${inside ? "inset " : ""}0 0 0 3px`;
  element.scrollIntoView({ block: "nearest", behavior });
  element.animate([{ boxShadow: `${ring} ${color}` }, { boxShadow: `${ring} transparent` }], { duration: 1600, easing: "ease-out" });
}

/** Scroll a message of a thread shown in `root` into view and mark it for a moment in `color`. */
function revealIn(root: HTMLElement, thread: { id: string; messages: readonly { id: string }[] }, messageId: string, color: string): void {
  const at = thread.messages.findIndex(({ id }) => id === messageId);
  if (at < 0) return;
  void messageToGoTo(root, { threadId: thread.id, index: at }).then((message) => {
    if (message != null) reveal(message.element, color, { behavior: message.behavior });
  });
}

/** How long the pointer rests on a pointer's chip before the thread shows the message it came with. */
const REST_MS = 2000;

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

/** Whether a unit is signed as it is now: its signature counts and it is not out of date. */
export function signedAsItIs(state: Pick<UnitState, "signatureCounts" | "reasons">): boolean {
  return state.signatureCounts && !state.reasons.includes(NotApprovedReason.OutOfDate);
}

/**
 * Why a unit is in a cascade, and whether it is signed as it is: its changes; for a unit the cascade holds
 * without changing it, the items it changed through which it holds the
 * unit; each open finding and choice on it; each open pointer naming it;
 * whether it is proposed; when it is left out only because it rests on
 * units with a finding or a choice, those units; and, for an item outside
 * the cascade, the registers where the cascade waits for its signature.
 */
const OnUnit = observer(function OnUnit({ work, unitId, changes, through, openReply }: { work: WorkGoneThrough; unitId: string; changes: readonly ItemChangesView[]; through: readonly string[]; openReply: (messageId: string) => void }) {
  const cascades = useCascades();
  const where = unitPlace(cascades, unitId);
  const changed = changes.find(({ itemId }) => itemId === unitId);
  const nameOf = (itemId: string) => (where == null ? REMOVED_ITEM : (where.store.itemNameOf(itemId) ?? REMOVED_ITEM));
  const notes = work.notes.filter(({ body }) => (body.kind === "pointer" ? body.places.some((place) => place.unitId === unitId) : body.unitId === unitId));
  const proposed = work.proposed.find((unit) => unit.unitId === unitId);
  const waiting = work.waiting.find((unit) => unit.unitId === unitId);
  const blocks = work.blocked.filter(({ by }) => by.includes(unitId));
  const labelOfUnit = (id: string) => unitPlace(cascades, id)?.store.unitLabel(id) ?? REMOVED_ITEM;
  const state = where?.store.unitState(unitId) ?? null;
  return (
    <Stack spacing={1}>
      <Stack direction="row" sx={{ alignItems: "center", gap: 1 }}>
        <Typography variant="subtitle1">{where == null ? REMOVED_ITEM : where.store.unitLabel(unitId)}</Typography>
        {state != null && signedAsItIs(state) && <Chip size="small" color="success" variant="outlined" label="Signed" />}
      </Stack>
      {changed != null && where != null && <ChangesOn store={where.store} item={changed} openReply={openReply} />}
      {changed == null && through.length > 0 && <Typography variant="body2">Held because of what the thread changed: {through.map(nameOf).join(", ")}.</Typography>}
      {blocks.length > 0 && <Typography variant="body2">Outside this thread. Its work in {blocks.map((line) => frontLabel(cascades, line)).join(", ")} waits for your signature here.</Typography>}
      {notes.map((note) => (
        <CascadeNote key={note.id} note={note} />
      ))}
      {proposed != null && <Typography variant="body2">Proposed to be signed in one act{proposed.ownWork ? ", on its agent's own work" : ""}.</Typography>}
      {waiting != null && <Typography variant="body2">Not proposed: it waits on {waiting.on.map(labelOfUnit).join(", ")}, which {waiting.on.length === 1 ? "has" : "have"} a finding or a choice open.</Typography>}
    </Stack>
  );
});

/** The panel's title, with the way to end going through beside it. */
function TitleRow({ children }: { children: ReactNode }) {
  const { end } = useGoingThrough();
  return (
    <Stack direction="row" sx={{ alignItems: "center", gap: 1, flexWrap: "wrap" }}>
      <Typography variant="subtitle1" sx={{ flexGrow: 1 }}>
        {children}
      </Typography>
      <Button size="small" onClick={end}>
        End
      </Button>
    </Stack>
  );
}

/**
 * Going through a cascade while the project is read-only but for the units
 * the cascade holds, which the spec owner can sign and edit, and, in the
 * group of the items outside it whose signatures it waits for, those items,
 * which they can sign, beside the
 * page and taking its own height from it: its groups in their rows, each
 * with how many units it holds, a pointer's leading to the message it came
 * with; each unit of the chosen group in turn, in the order the spec shows
 * them, shown in its register with the focus on it, with why it is in the
 * cascade, and marked signed once it is signed as it is, staying in place
 * until another group is chosen, but in the Signable group, which it
 * leaves once signed; and, in a column of its own, its thread as
 * a thread shows, open to the spec owner's messages.
 */
export const GoingThroughPanel = observer(function GoingThroughPanel({ place, groups, group, at }: { place: ThreadPlace; groups: readonly Group[]; group: Group | null; at: UnitShown | null }) {
  const cascades = useCascades();
  const theme = useTheme();
  const { end, chooseGroup, show } = useGoingThrough();
  const work = useCascade(place) ?? NO_WORK;
  const [reasons, setReasons] = useState<CascadeReasons>({ changes: [], heldThrough: {} });
  const [problem, setProblem] = useState<string | null>(null);
  const dock = useThreadDock();
  const [threadShown, setThreadShown] = useState(true);
  /** A message to show once the thread, closed when it was asked for, shows again. */
  const [messageToShow, setMessageToShow] = useState<string | null>(null);
  const resting = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (resting.current != null) clearTimeout(resting.current);
  }, []);
  const index = group == null || at == null ? -1 : group.unitIds.indexOf(at.unitId);
  const unitId = group?.unitIds[index] ?? null;
  const changeCount = work.changed.length;
  const heldCount = groups.find(({ id }) => id === "held")?.unitIds.length ?? 0;
  const store = cascades.scopeStore(place.scopeId);
  const thread = store?.threads.find(({ id }) => id === place.threadId) ?? null;
  const messageCount = thread?.messages.length ?? 0;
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
  }, [cascades.client, place.scopeId, place.threadId, changeCount, heldCount, messageCount]);
  const where = unitId == null ? null : unitPlace(cascades, unitId);
  const whereScopeId = where?.scopeId ?? null;
  const whereRegister = where?.register ?? null;
  // Sent to the unit it shows already, it gives that the focus again.
  useEffect(() => {
    if (unitId != null && whereScopeId != null && whereRegister != null) requestPlace({ scopeId: whereScopeId, register: whereRegister, unitId }, { leavePreview: true });
  }, [unitId, whereScopeId, whereRegister, at]);
  useShortcut(useMemo<ShortcutBinding>(() => ({ id: "end-going-through", key: "Escape", when: (event) => !isEditableTarget(event.target), action: end }), [end]));
  const mark = theme.palette.warning.main;
  /** Scroll a message of the thread in the dock into view and mark it for a moment. */
  const revealMessage = (messageId: string) => {
    if (dock != null && thread != null) revealIn(dock, thread, messageId, mark);
  };
  useEffect(() => {
    if (messageToShow == null || !threadShown || dock == null || thread == null) return;
    revealIn(dock, thread, messageToShow, mark);
    setMessageToShow(null);
  }, [messageToShow, threadShown, dock, thread, mark]);
  // Only a preview lacks the thread, where it shows the project before the thread was opened: a thread gone from the project now is no longer gone through.
  if (store == null || thread == null) {
    return (
      <Paper square elevation={0} sx={{ flexShrink: 0, borderTop: 1, borderColor: "divider", p: 2 }} aria-label="Going through the cascade">
        <TitleRow>Going through the cascade of a thread opened after the state in this preview</TitleRow>
      </Paper>
    );
  }
  /** Bring a message of the thread into view in the dock and mark it for a moment, showing the thread first if it is closed. */
  const showMessage = (messageId: string) => {
    if (!threadShown) {
      setThreadShown(true);
      setMessageToShow(messageId);
      return;
    }
    revealMessage(messageId);
  };
  /** A pointer's message shows once the pointer has rested on its chip a while, so passing over the chips moves nothing. */
  const restOn = (messageId: string) => {
    leave();
    resting.current = setTimeout(() => showMessage(messageId), REST_MS);
  };
  const leave = () => {
    if (resting.current != null) clearTimeout(resting.current);
    resting.current = null;
  };
  /** The message a pointer's group came with; null for any other group. */
  const pointerMessage = (each: Group) => (each.section === "pointers" ? (work.notes.find(({ id }) => `pointer:${id}` === each.id)?.messageId ?? null) : null);
  const go = (step: number) => {
    if (group == null) return;
    show(group.unitIds[(index + step + group.unitIds.length) % group.unitIds.length]!);
  };
  return (
    // The panel shows units and messages away from the register view, so they read their mentions in the thread's module or product level, with previews of their own.
    <InModule store={store} scopeId={place.scopeId}>
      <ItemPreviewProvider>
        <Paper square elevation={0} sx={{ flexShrink: 0, height: "42vh", minHeight: 280, display: "flex", borderTop: 1, borderColor: "divider" }} aria-label="Going through the cascade">
          <Stack spacing={1.5} sx={{ flexGrow: 1, minWidth: 0, overflowY: "auto", p: 2 }}>
            <TitleRow>
              Going through the cascade of the thread on {store.registerLabel(thread.register)} · read-only but for {group?.id === BLOCKING_GROUP ? "signing what it waits for" : "what it holds"} and messages in its thread
            </TitleRow>
            {problem != null && <Alert severity="error">{problem}</Alert>}
            <Box sx={{ display: "grid", gridTemplateColumns: "auto 1fr", columnGap: 2, rowGap: 1, alignItems: "center" }}>
              {SECTIONS.map(({ section, label }) => {
                const shown = groups.filter((each) => each.section === section);
                if (shown.length === 0) return null;
                return (
                  <Fragment key={section}>
                    <Typography variant="overline" color="text.secondary" sx={{ lineHeight: 1.5 }}>
                      {label}
                    </Typography>
                    <Stack direction="row" sx={{ gap: 0.5, flexWrap: "wrap", minWidth: 0 }}>
                      {shown.map((each) => {
                        const messageId = pointerMessage(each);
                        return (
                          <Tooltip key={each.id} title={section === "pointers" ? each.label : ""}>
                            <Chip
                              size="small"
                              label={`${each.label} · ${each.unitIds.length}`}
                              color={group?.id === each.id ? "primary" : "default"}
                              variant={group?.id === each.id ? "filled" : "outlined"}
                              sx={section === "pointers" ? { maxWidth: 260 } : undefined}
                              onMouseEnter={messageId == null ? undefined : () => restOn(messageId)}
                              onMouseLeave={leave}
                              onClick={() => {
                                chooseGroup(each.id);
                                if (messageId != null) showMessage(messageId);
                              }}
                            />
                          </Tooltip>
                        );
                      })}
                    </Stack>
                  </Fragment>
                );
              })}
            </Box>
            {group != null && unitId != null && (
              <>
                <Stack direction="row" sx={{ alignItems: "center", gap: 1 }}>
                  <Button size="small" onClick={() => go(-1)}>
                    Previous
                  </Button>
                  <Typography variant="body2">
                    {index + 1} of {group.unitIds.length}
                  </Typography>
                  <Button size="small" onClick={() => go(1)}>
                    Next
                  </Button>
                </Stack>
                <OnUnit work={work} unitId={unitId} changes={reasons.changes.filter(({ itemId }) => itemId === parseUnitId(unitId).itemId)} through={reasons.heldThrough[unitId] ?? []} openReply={showMessage} />
              </>
            )}
          </Stack>
        </Paper>
        {dock != null &&
          createPortal(
            threadShown ? (
              <ThreadView
                register={thread.register}
                place={threadPlace(thread)}
                form="docked"
                anchor={null}
                editable
                autoFocus={false}
                focusMessage={null}
                onMessageFocused={() => {}}
                onShow={() => {}}
                onClose={() => setThreadShown(false)}
              />
            ) : (
              <Paper square variant="outlined" sx={{ display: "flex", alignItems: "flex-start", pt: 1, px: 0.25, borderTop: 0, borderBottom: 0, borderRight: 0 }}>
                <Tooltip title="Show the thread" placement="left">
                  <IconButton size="small" aria-label="Show the thread" onClick={() => setThreadShown(true)}>
                    <Forum fontSize="small" />
                  </IconButton>
                </Tooltip>
              </Paper>
            ),
            dock,
          )}
      </ItemPreviewProvider>
    </InModule>
  );
});
