import type { AgentId } from "agents";
import { parseUnitId } from "workflow";

/** An agent's change, by the agent and when it was made. */
export interface AgentChange {
  agentId: AgentId;
  at: string;
}

/**
 * The latest change agents made for open cascades, the spec owner's changes
 * not counting: to each item, by its id, and to an item of each register,
 * by `scopeId/register`.
 */
export interface LastChanges {
  items: Record<string, AgentChange>;
  registers: Record<string, AgentChange>;
}

/**
 * The agent that last changed the unit a thread is, or is to be, on or an
 * item of its register, as `lastChanges` gives them; null for none.
 */
export function lastChanger(lastChanges: LastChanges, scopeId: string, register: string, unitId: string | null): AgentId | null {
  const onItem = unitId == null ? undefined : lastChanges.items[parseUnitId(unitId).itemId];
  const inRegister = lastChanges.registers[`${scopeId}/${register}`];
  const latest = onItem == null ? inRegister : inRegister == null || onItem.at >= inRegister.at ? onItem : inRegister;
  return latest?.agentId ?? null;
}
