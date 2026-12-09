"use client";

import { RateReview } from "@mui/icons-material";
import { Alert, Button, Link, ListSubheader, MenuItem, Popover, Stack, TextField } from "@mui/material";
import { observer } from "mobx-react-lite";
import { useState } from "react";

import { labelOfId } from "agents";
import { useAgents } from "agents/ui";
import { threadKey } from "cascades";
import { attempt } from "components/notices";

import type { AssignTarget } from "../host";
import { choicesFor, firstAgent } from "./choices";
import { useDelegation } from "./context";

/** What a Review request asks for: everything the thread or the register is on, or what changed since the thread's latest Review answer. */
export type ReviewOf = "everything" | "what changed";

/** A choice of the panel's agent list, by the value it is kept under. */
const NO_AGENT = "";

/**
 * The panel a Review request is sent from: the agent it goes to,
 * preselected; a warning while that agent did work in the thread or took
 * part in what it is on; the main button, focused; and a quiet way to add
 * a message of the spec owner's own.
 */
const ReviewPanel = observer(function ReviewPanel({
  scopeId,
  register,
  threadId,
  of,
  label,
  anchor,
  onClose,
}: {
  scopeId: string;
  register: string;
  threadId: string | null;
  of: ReviewOf;
  label: string;
  anchor: HTMLElement;
  onClose: () => void;
}) {
  const delegation = useDelegation();
  const agents = useAgents().view;
  const store = delegation.scopeStore(scopeId);
  const place = { scopeId, register, threadId };
  const choices = store == null ? null : choicesFor(agents, delegation.view, store, place, "review");
  const preselected = firstAgent(delegation.view, place, "review");
  const [chosen, setChosen] = useState<string>(preselected != null && choices?.offered.some(({ id, problem }) => id === preselected && problem == null) ? `agent:${preselected}` : NO_AGENT);
  const [writing, setWriting] = useState(false);
  const [text, setText] = useState("");
  if (choices == null) return null;
  const target: AssignTarget | null = chosen.startsWith("agent:") ? { agent: chosen.slice("agent:".length) } : chosen.startsWith("template:") ? { template: chosen.slice("template:".length) } : null;
  const ownWork = threadId == null ? delegation.view.registerOwnWork[`${scopeId}/${register}`] : delegation.view.threadOwnWork[threadKey({ scopeId, threadId })];
  const ownWorkOf = target != null && "agent" in target && (ownWork ?? []).includes(target.agent) ? target.agent : null;
  const send = () => {
    onClose();
    attempt(() => delegation.client.requestReview({ scopeId, register, threadId, of, text }, target), "The review could not be asked for.");
  };
  return (
    <Popover open anchorEl={anchor} onClose={onClose} anchorOrigin={{ vertical: "bottom", horizontal: "left" }}>
      <Stack spacing={1.5} sx={{ p: 2, width: 360, maxWidth: "100vw" }}>
        <TextField select size="small" label="Agent" value={chosen} onChange={(event) => setChosen(event.target.value)}>
          <MenuItem value={NO_AGENT}>No agent</MenuItem>
          {choices.offered.map(({ id, label: agentLabel, problem }) => (
            <MenuItem key={id} value={`agent:${id}`} disabled={problem != null}>
              {agentLabel}
            </MenuItem>
          ))}
          {choices.others.length > 0 && <ListSubheader>Other agents</ListSubheader>}
          {choices.others.map(({ id, label: agentLabel, problem }) => (
            <MenuItem key={id} value={`agent:${id}`} disabled={problem != null}>
              {agentLabel}
            </MenuItem>
          ))}
          {choices.templates.length > 0 && <ListSubheader>A new agent from a template</ListSubheader>}
          {choices.templates.map(({ id, name, problem }) => (
            <MenuItem key={id} value={`template:${id}`} disabled={problem != null}>
              {name}
            </MenuItem>
          ))}
        </TextField>
        {ownWorkOf != null && (
          <Alert severity="warning" variant="outlined">
            “{labelOfId(agents.agents, ownWorkOf)}” did work in this thread or took part in what it is on, so it would review its own work.
          </Alert>
        )}
        {writing ? (
          <TextField size="small" multiline minRows={2} maxRows={6} label="Your message" value={text} onChange={(event) => setText(event.target.value)} />
        ) : (
          <Link component="button" variant="caption" underline="hover" sx={{ alignSelf: "flex-start" }} onClick={() => setWriting(true)}>
            Add a message
          </Link>
        )}
        <Button variant="contained" autoFocus startIcon={<RateReview />} onClick={send}>
          {label}
        </Button>
      </Stack>
    </Popover>
  );
});

/** A button that opens the panel a Review request is sent from. */
export function ReviewRequestButton(props: { scopeId: string; register: string; threadId: string | null; of: ReviewOf; label: string; disabled?: boolean; variant?: "contained" | "outlined" | "text" }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const { disabled = false, variant = "outlined", ...panel } = props;
  return (
    <>
      <Button size="small" variant={variant} disabled={disabled} startIcon={<RateReview />} onClick={(event) => setAnchor(event.currentTarget)}>
        {props.label}
      </Button>
      {anchor != null && <ReviewPanel {...panel} anchor={anchor} onClose={() => setAnchor(null)} />}
    </>
  );
}
