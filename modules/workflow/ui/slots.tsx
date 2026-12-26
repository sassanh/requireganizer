"use client";

import { createContext, type ReactNode, useCallback, useContext } from "react";

import { type WorkflowModule } from "../module";
import { authorLabel, type Thread, type ThreadMessage, waitsForSpecOwner } from "../threads";
import { useWorkflowView } from "./context";

/** Where a thread's message goes: its register, the unit or null for the register itself or a unit gone, the thread, if open, and how to send it. */
export interface ThreadSendProps {
  register: string;
  unitId: string | null;
  threadId: string | null;
  /** Sends the message written and resolves to the thread it went to, or null when nothing was sent. */
  send: () => Promise<string | null>;
}

/**
 * The places in a register, a unit and a thread where another module shows a
 * part of its own, such as who is answering. The page fills them where it
 * composes its modules; the workflow names no module that fills them.
 */
export interface WorkflowSlots {
  /** Under a register's header. */
  register?: (props: { register: string; preview: boolean }) => ReactNode;
  /** On a register's button in the register panel, beside its label, such as a badge of its open threads. */
  registerBadge?: (props: { register: string; preview: boolean }) => ReactNode;
  /** After a register's own open threads, as rows like theirs: threads of other places shown there too, such as a thread whose cascade holds a unit of the register; `tab` names the tab the register shows. */
  registerThreads?: (props: { register: string; preview: boolean; tab: string }) => ReactNode;
  /** In a unit's frame, beside its actions. */
  unit?: (props: { unitId: string; preview: boolean }) => ReactNode;
  /**
   * In a unit's More menu, after the unit's own entries: menu items, each
   * calling `close` once chosen, and none where the module has nothing to
   * offer on the unit, so a unit with no entries shows no menu. Given as a
   * list, not a fragment, since a menu reads its items one by one.
   */
  unitMenu?: (props: { module: WorkflowModule; unitId: string; preview: boolean; close: () => void }) => ReactNode[];
  /** In a unit's frame, under its content, on lines of their own. */
  unitNotes?: (props: { unitId: string; preview: boolean }) => ReactNode;
  /** In an open thread's title bar, before its own buttons, such as icon buttons acting on the thread. */
  threadActions?: (props: { threadId: string; preview: boolean }) => ReactNode;
  /**
   * In an open thread's More menu, before its own entries: menu items, each
   * calling `close` once chosen, given as a list, as in a unit's.
   */
  threadMenu?: (props: { threadId: string; preview: boolean; close: () => void }) => ReactNode[];
  /** At the start of an open thread's send row: the spec owner's own next step in it, such as signing in one act what a review found nothing wrong with; null while there is none. */
  threadNext?: (props: { threadId: string; preview: boolean }) => ReactNode;
  /** Whether another module has something left in an open thread, such as an answer an agent is to give or a change to sign; once none has, resolving it is the spec owner's next step. */
  threadUnfinished?: (threadId: string) => boolean;
  /** What an open thread shows of itself once its title row is expanded, lying over its messages, such as its workers and its counts, given the way to collapse the row again, such as once an action goes on in the thread's message box; rendered only while expanded. */
  thread?: (props: { threadId: string; preview: boolean; collapse: () => void }) => ReactNode;
  /** What another module does with a key pressed in an open thread outside a field, such as a shortcut of its own, given the way to leave the thread and the overlays around it; true once it took the key. */
  threadKey?: (threadId: string, event: KeyboardEvent, leave: () => void) => boolean;
  /** Under a thread message, on lines of their own. */
  message?: (props: { threadId: string; messageId: string; preview: boolean }) => ReactNode;
  /** In place of a thread message's text, such as for a message that asks for something besides an answer; null to show its text. */
  messageBody?: (props: { threadId: string; messageId: string; preview: boolean }) => ReactNode | null;
  /**
   * Whom open threads wait for, by thread id, where another module says it
   * in place of their last message: whether the spec owner, and whom in a
   * few words, such as "Ada has it".
   */
  threadWaits?: ReadonlyMap<string, ThreadWait>;
  /**
   * Another module's lock of the page, such as while the spec owner goes
   * through what a thread brought: the page offers no way to change the
   * project, resolving a thread included, but moves in the project's
   * history, a signature where `signable` says, editing, removing or
   * returning to its signed version an item where `edits` says, and what
   * `allows` says of a thread, such as a message in it. It keeps editing out
   * of the spec owner's way and refuses nothing the project is asked.
   */
  lock?: { signable(unitId: string): boolean; edits(itemId: string): boolean; allows(threadId: string): boolean } | null;
  /**
   * The units the page shows alone, such as one group of what a thread
   * brought while the spec owner goes through it: every other unit is
   * hidden, and so are each register and each module or product level
   * (by its id in `scopes`) that shows none of them; null shows every unit.
   */
  shownAlone?: { units: ReadonlySet<string>; scopes: ReadonlySet<string> } | null;
  /** Under the page's registers, taking a height of its own from them, such as going through what a thread brought. */
  dock?: () => ReactNode;
  /** Why another module takes no message in an open thread now, such as one whose work is set aside; null while it takes them. */
  threadClosed?: (threadId: string) => string | null;
  /** Why another module opens no thread on a unit now, such as one another thread's work holds; null while one opens. */
  unitClosed?: (unitId: string) => string | null;
  /** Resolved threads on other places that another module shows among a unit's resolved threads, such as those whose work changed it. */
  resolvedThreads?: (unitId: string) => readonly Thread[];
  /** An agent, by the id another module gives it, as that module names it. */
  agentLabel?: (agentId: string) => string;
  /** Beside an open thread's send button, before its own buttons, such as a way to ask for something besides an answer. */
  sendActions?: (props: { threadId: string; preview: boolean }) => ReactNode;
  /** In place of a thread's send button, and what its send key does. */
  send?: {
    render: (props: ThreadSendProps & { label: string; disabled: boolean }) => ReactNode;
    /** What the send key does, with no choice made. */
    submit: (props: ThreadSendProps) => Promise<void>;
  };
}

export const workflowSlotsContext = createContext<WorkflowSlots>({});

type ShownSlot = "register" | "registerThreads" | "unit" | "unitNotes" | "thread" | "message";

/** What fills a slot, or nothing while no module fills it. */
export function Slot<Name extends ShownSlot>({ name, props }: { name: Name; props: Parameters<NonNullable<WorkflowSlots[Name]>>[0] }) {
  const fill = useContext(workflowSlotsContext)[name] as ((props: unknown) => ReactNode) | undefined;
  return fill == null ? null : <>{fill(props)}</>;
}

/** The slots the page filled, such as to show a send button of its own. */
export function useWorkflowSlots(): WorkflowSlots {
  return useContext(workflowSlotsContext);
}

/** Whether a unit of the module the page shows can be signed now: it is signable, and another module's lock, if any, lets it be signed. */
export function useCanSign(): (unitId: string) => boolean {
  const { module } = useWorkflowView();
  const lock = useContext(workflowSlotsContext).lock ?? null;
  return (unitId) => module.signable(unitId) && (lock == null || lock.signable(unitId));
}

/** Whether an act of a thread, such as a message in it, goes ahead now: nothing locks the project, or the lock allows the thread. A thread not yet opened, `null`, is allowed only while nothing locks the project. */
export function threadAllowed(lock: WorkflowSlots["lock"], threadId: string | null): boolean {
  return lock == null || (threadId != null && lock.allows(threadId));
}

/** Whether an item can be edited, removed or returned to its signed version now as far as another module's lock says: nothing locks the project, or the lock lets the item be edited. */
export function itemEditAllowed(lock: WorkflowSlots["lock"], itemId: string): boolean {
  return lock == null || lock.edits(itemId);
}

/** `threadAllowed` by the lock of the slots the page has. */
export function useThreadAllowed(): (threadId: string | null) => boolean {
  const lock = useContext(workflowSlotsContext).lock;
  return (threadId) => threadAllowed(lock, threadId);
}

/** Whom an open thread waits for: whether the spec owner, and whom in a few words. */
export interface ThreadWait {
  forSpecOwner: boolean;
  who: string;
}

const NO_WAITS: ReadonlyMap<string, ThreadWait> = new Map();

/**
 * Whom an open thread waits for, with what the page's modules say of it:
 * the one reading behind every mark, count and row of threads waiting for
 * the spec owner.
 */
export function useThreadWait(): (thread: Thread) => ThreadWait {
  const said = useContext(workflowSlotsContext).threadWaits ?? NO_WAITS;
  return useCallback(
    (thread: Thread) => {
      const wait = said.get(thread.id);
      const forSpecOwner = waitsForSpecOwner(thread, wait?.forSpecOwner);
      return { forSpecOwner, who: wait?.who ?? (forSpecOwner ? "Waits for you" : "Waits for a reply") };
    },
    [said],
  );
}

/** Whether an open thread waits for the spec owner, as `useThreadWait` reads it. */
export function useWaitsForSpecOwner(): (thread: Thread) => boolean {
  const waitOf = useThreadWait();
  return useCallback((thread: Thread) => waitOf(thread).forSpecOwner, [waitOf]);
}

/** An agent, by its id, as `agentLabel` names it. */
export function useAgentLabel(): (agentId: string) => string {
  return useContext(workflowSlotsContext).agentLabel ?? UNNAMED_AGENT;
}

/** While no module names agents. */
const UNNAMED_AGENT = () => "An agent";

/** Who wrote a message, an agent as `agentLabel` names it. */
export function useAuthorLabel(): (message: ThreadMessage) => string {
  const agentLabel = useAgentLabel();
  return useCallback((message: ThreadMessage) => authorLabel(message.author, agentLabel), [agentLabel]);
}
