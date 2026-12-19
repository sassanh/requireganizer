"use client";

import { Alert, AlertTitle, Stack, Typography } from "@mui/material";
import type { ReactNode } from "react";

import { labelOfId } from "agents";
import { useAgents } from "agents/ui";
import { howLongAgo } from "lib/elapsed";
import { WrittenText } from "workflow/ui";

import type { NoteView } from "../view";

/**
 * What an agent left for the spec owner, such as a finding or a request to
 * park: what it is, on a line of its own; when, and what happened since, on
 * the next; what it says; and the ways to act on it, on a row of their own
 * under it, so they never narrow what it says.
 */
export function AgentNote({
  severity,
  title,
  when,
  actions = null,
  children,
}: {
  severity: "warning" | "info";
  title: ReactNode;
  when: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Alert severity={severity} variant="outlined" sx={{ "& .MuiAlert-message": { flexGrow: 1, minWidth: 0 } }}>
      <AlertTitle sx={{ mb: 0 }}>{title}</AlertTitle>
      <Typography variant="caption" sx={{ display: "block", opacity: 0.8, mb: 1 }}>
        {when}
      </Typography>
      {children}
      {actions != null && <Stack direction="row" sx={{ gap: 1, mt: 1.5, justifyContent: "flex-end", flexWrap: "wrap" }}>{actions}</Stack>}
    </Alert>
  );
}

const NOTE_TITLES: Record<NoteView["body"]["kind"], string> = {
  finding: "Finding by",
  choice: "Yours to decide, named by",
  pointer: "Pointed to by",
};

/**
 * A finding, choice or pointer an agent gave in a thread's cascade: by whom,
 * whether on its own work, when, marked for rechecking once its unit changed
 * since; a finding's how and rule, the choice its unit makes, or a pointer's
 * text; and the ways to act on it.
 */
export function CascadeNote({ note, actions = null }: { note: NoteView; actions?: ReactNode }) {
  const agents = useAgents().view.agents;
  return (
    <AgentNote
      severity={note.body.kind === "finding" ? "warning" : "info"}
      title={`${NOTE_TITLES[note.body.kind]} “${labelOfId(agents, note.agentId)}”${note.ownWork ? ", on its own work" : ""}`}
      when={`${howLongAgo(note.at)}${note.recheck ? " · changed since: recheck" : ""}`}
      actions={actions}
    >
      <NoteText note={note} />
    </AgentNote>
  );
}

/** What a note says: a finding's how and rule, the choice a unit makes, or a pointer's text. */
function NoteText({ note }: { note: NoteView }) {
  switch (note.body.kind) {
    case "choice":
      return <WrittenText text={note.body.choice} />;
    case "pointer":
      return <Typography variant="body2">{note.body.text}</Typography>;
    case "finding":
      return (
        <>
          <WrittenText text={note.body.how} />
          <Typography variant="caption" color="text.secondary" sx={{ display: "block", mt: 0.5 }}>
            Rule: {note.body.rule}
          </Typography>
        </>
      );
  }
}
