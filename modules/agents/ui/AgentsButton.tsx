"use client";

import { SmartToy } from "@mui/icons-material";
import { Badge, IconButton } from "@mui/material";
import { useMemo, useState } from "react";

import { ActionTooltip } from "actions/ActionHint";
import { isEditableTarget, isOverlayTarget, type ShortcutBinding, useShortcut } from "hooks/shortcuts";

import AgentsDialog, { type AgentSlot, type AgentsTab } from "./AgentsDialog";
import { useAgents } from "./context";
import { agentsShortcut } from "./shortcuts";

/**
 * Opens the agents and templates, with the tabs other modules add and what
 * another module shows of each agent in its info box, from the top bar or
 * with its key. Its badges count, top right in the attention
 * colour, the coding agents asking to be let in and, bottom right, when
 * another module gives it, how many agents are available.
 */
export default function AgentsButton({ tabs, agentSlot, available }: { tabs?: readonly AgentsTab[]; agentSlot?: AgentSlot; available?: number }) {
  const { view } = useAgents();
  const [open, setOpen] = useState(false);
  const asking = view.agents.filter((agent) => agent.askingToLetIn).length;
  const binding = useMemo<ShortcutBinding>(
    () => ({ id: "open-agents", ...agentsShortcut, when: (event) => !isEditableTarget(event.target) && !isOverlayTarget(event.target), action: () => setOpen(true) }),
    [],
  );
  useShortcut(binding);
  const said = [
    ...(asking === 0 ? [] : [`${asking} ${asking === 1 ? "asks" : "ask"} to be let in`]),
    ...(available == null ? [] : [`${available} ${available === 1 ? "agent" : "agents"} available`]),
  ];
  const label = said.length === 0 ? "Agents" : `Agents: ${said.join(", ")}`;
  return (
    <>
      <ActionTooltip name="Agents" shortcut={agentsShortcut}>
        <IconButton aria-label={label} onClick={() => setOpen(true)}>
          <Badge color="default" showZero invisible={available == null} badgeContent={available} anchorOrigin={{ vertical: "bottom", horizontal: "right" }}>
            <Badge color="warning" badgeContent={asking}>
              <SmartToy />
            </Badge>
          </Badge>
        </IconButton>
      </ActionTooltip>
      <AgentsDialog open={open} onClose={() => setOpen(false)} tabs={tabs} agentSlot={agentSlot} />
    </>
  );
}
