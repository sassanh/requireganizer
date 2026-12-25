import type { AgentId } from "agents/record";
import type { ItemVersion, ThreadWorkRules } from "workflow";

import type { FrontWork, RegisterToSign, RegisterWork } from "./desk";
import type { BehindRegister, BlockedRegister } from "./front";
import type { PointedPlace } from "./notes";
import type { ChangeAuthor, ParkDecision, ThreadPlace } from "./record";

/** A finding, choice or pointer open in a thread, as the page shows it: what it says, who gave it, when and with which reply, and for a finding or a choice whether its unit changed since, which marks it for rechecking, and whether its agent took part in the unit. */
export interface NoteView {
  id: string;
  scopeId: string;
  threadId: string;
  /** The reply it came with; null for a pointer sent with a write and no reply. */
  messageId: string | null;
  agentId: AgentId;
  at: string;
  body: { kind: "finding"; unitId: string; itemId: string; rule: string; how: string } | { kind: "choice"; unitId: string; itemId: string; choice: string } | { kind: "pointer"; places: PointedPlace[]; text: string };
  recheck: boolean;
  ownWork: boolean;
}

/** A unit a thread proposes, as the page shows it: what a signature on it covered when it was checked, whether its agent took part in it, and the Review answer that checked it. */
export interface ProposedView {
  unitId: string;
  itemId: string;
  covers: string;
  ownWork: boolean;
  answer: { messageId: string; agentId: AgentId };
}

/** A thread as a cascade names it: where it is, and what it is on. */
export type NamedThread = ThreadPlace & { label: string };

/** A thread whose cascade's Hold an action would reach into, named, with whether it can be parked: a cascade that holds nothing now cannot. */
export type ReachedThread = NamedThread & { parkable: boolean };

/** An agent's request to park threads, as the page shows it in the thread it was made in. */
export interface ParkRequestView {
  id: string;
  agentId: AgentId;
  at: string;
  threads: NamedThread[];
  decided: ParkDecision | null;
}

/** A thread's cascade as the page shows it. */
export interface CascadeView {
  scopeId: string;
  threadId: string;
  register: string;
  /** The items it has changed now. */
  changed: string[];
  notes: NoteView[];
  proposed: ProposedView[];
  /** The units it leaves out of its proposal only because they rest on units with a finding or a choice open in it, each with those units. */
  waiting: { unitId: string; on: string[] }[];
  /** Its replies that are Review answers, by message id. */
  reviewAnswers: string[];
  /** Whether the offer to sign the proposed units in one act stands: the thread is open, not parked, and a proposed unit can be signed as proposed. */
  offered: boolean;
  /** Whether something is left in it before its thread is done: it is parked, a unit it holds is not signed, or a finding, a choice or a pointer is open. */
  unfinished: boolean;
  /** Whether it can be parked: its thread is open, it is not parked, and its cascade holds something. */
  parkable: boolean;
  /** While it is parked: how many changes it set aside, and whether every changed item is still as it was before its change, so that it unparks directly. */
  parked: { changes: number; unparksDirectly: boolean } | null;
  /** Its thread was resolved while it was parked, which dropped its parked changes. */
  resolvedWhileParked: boolean;
  parkRequests: ParkRequestView[];
  /** Its front, while its thread is open: the registers where its work can be done now, each with whose turn it is there, as `CascadeWork` says. */
  front: FrontWork[];
  /** The registers off its front with a finding or a choice of it to address now. */
  offFront: RegisterWork[];
  /** The registers that would be at its front, or off it, did they not wait for other registers of it, each with those to go to first. */
  behind: BehindRegister[];
  /** Every register with something reviewed to sign now, whatever else is left there. */
  toSign: RegisterToSign[];
  /** Every register where something it holds waits only for signatures on items outside it, with those items. */
  blocked: BlockedRegister[];
}

/** What the page shows of Cascades, and the tables the page's project follows in place of parts of the stage rule. */
export interface CascadesView {
  /** Each thread's cascade, for every thread that has anything to show. */
  cascades: CascadeView[];
  /** The thread holding each unit under a Hold, by the unit's id. */
  holds: Record<string, NamedThread>;
  /**
   * The resolved threads to show among an item's resolved threads besides
   * those on the item itself, by the item's id: each resolved thread whose
   * cascade changed the item.
   */
  resolvedOn: Record<string, ThreadPlace[]>;
  /** Each frozen thread, by its id, with the thread whose cascade holds what it is on: it takes no message and is assigned to no agent. */
  frozen: Record<string, NamedThread>;
  /** The open threads that keep nothing they are on from being approved or complete: those with changes, those parked, and those frozen. */
  nonBlocking: string[];
  /** Why a register is closed to the writes made for a thread, by thread id, then by `scopeId/register`; a register not named is open to them. */
  closedToWrites: Record<string, Record<string, string>>;
  /** Why a unit under a Hold cannot be signed yet, by unit id; a unit not named can be. */
  closedToSigning: Record<string, string>;
  /** The items open threads' cascades changed, which are kept after they leave their registers. */
  keptItems: string[];
}

export const EMPTY_CASCADES_VIEW: CascadesView = { cascades: [], holds: {}, resolvedOn: {}, frozen: {}, nonBlocking: [], closedToWrites: {}, closedToSigning: {}, keptItems: [] };

/** The key `closedToWrites` names a register of a module or of the product level by. */
export const registerKey = (scopeId: string, register: string): string => `${scopeId}/${register}`;

/** The rules a page's project follows for threads and the units cascades hold, read from the tables of the view `view` gives. */
export function rulesOfView(view: () => CascadesView): ThreadWorkRules {
  return {
    blocksWhatItIsOn: (threadId) => !view().nonBlocking.includes(threadId),
    holdingThread: (unitId) => view().holds[unitId]?.threadId ?? null,
    closedToMessages: () => null,
    closedToWrites: (scopeId, threadId, register) => (scopeId == null ? null : (view().closedToWrites[threadId]?.[registerKey(scopeId, register)] ?? null)),
    closedToSigning: (unitId) => view().closedToSigning[unitId] ?? null,
    keptItems: () => new Set(view().keptItems),
  };
}

/** One change made to an item for a thread: by whom, when, and the reply that tells of it: the one it came with, or, for an agent's change sent with no reply, that agent's next reply in the thread. */
export interface MadeChangeView {
  by: ChangeAuthor;
  at: string;
  replyId: string | null;
}

/** An item a cascade changed: its kind, what it was before the cascade's change, and every change made to it for the thread, oldest first. */
export interface ItemChangesView {
  itemId: string;
  kind: string;
  before: ItemVersion | null;
  changes: MadeChangeView[];
}

/** Why each unit is in a cascade, as going through it shows: each item it changed, with its changes, and, for each other unit it holds, the items it changed through which it holds the unit. */
export interface CascadeReasons {
  changes: ItemChangesView[];
  /** By unit id. */
  heldThrough: Record<string, string[]>;
}
