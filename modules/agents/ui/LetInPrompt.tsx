"use client";

import { Block, ErrorOutlined, WarningAmber } from "@mui/icons-material";
import { Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle, Stack, Typography } from "@mui/material";
import { type ReactNode, useState } from "react";

import { attempt } from "components/notices";

import type { ConnectionDetails } from "../record";
import { type AgentView, NameRequestAnswer } from "../view";
import { detailLines } from "./AgentsDialog";
import { useAgents } from "./context";

/**
 * Asks the spec owner whether to let in each coding agent that named itself
 * or whose session connected again, one at a time, with the name it gave
 * itself and what its connection tells of it. A coding agent that gave itself
 * the name of a coding agent not connected is asked about as a danger, beside
 * what that agent's connection last told.
 */
export default function LetInPrompt() {
  const { client, view } = useAgents();
  const asking = view.agents.find((agent) => agent.askingToLetIn);
  if (asking == null) return null;
  if (asking.nameRequest != null) {
    const answer = (given: NameRequestAnswer) => attempt(() => client.answerNameRequest(asking.id, given), "The answer could not be given.");
    // Each request starts at its first dialog, even when another follows at once.
    return <NameRequestPrompt key={`${asking.id} ${asking.nameRequest.askerId}`} holder={asking} asker={asking.nameRequest.details} answer={answer} />;
  }
  const answer = (letIn: boolean) => attempt(() => client.answerLetIn(asking.id, letIn), "The answer could not be given.");
  return (
    <Dialog open aria-labelledby="let-in-title" onClose={() => {}}>
      <DialogTitle id="let-in-title">Let in the coding agent “{asking.name}”?</DialogTitle>
      <DialogContent>
        <DialogContentText component="ul" sx={{ m: 0, pl: 2 }}>
          {detailLines(asking.details).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </DialogContentText>
        <DialogContentText sx={{ mt: 1 }}>Until you let it in, it can only name itself.</DialogContentText>
      </DialogContent>
      <DialogActions>
        <Button onClick={() => answer(false)}>Refuse</Button>
        <Button variant="contained" autoFocus onClick={() => answer(true)}>
          Let in
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/**
 * Asks what to do about a new coding agent that gave itself the name of a
 * coding agent not connected: refuse, the default; archive that agent so the
 * new one takes its name; or, after a second confirmation that spells out
 * what it means, let the new one go on as that agent.
 */
function NameRequestPrompt({ holder, asker, answer }: { holder: AgentView; asker: ConnectionDetails; answer: (given: NameRequestAnswer) => void }) {
  const [confirmingGoOn, setConfirmingGoOn] = useState(false);
  if (confirmingGoOn) return <GoOnAsConfirmation holder={holder} onBack={() => setConfirmingGoOn(false)} onConfirm={() => answer(NameRequestAnswer.GoOnAs)} />;
  return (
    <Dialog open fullWidth maxWidth="sm" aria-labelledby="name-request-title" aria-describedby="name-request-danger" onClose={() => {}} slotProps={{ paper: { sx: { borderTop: 4, borderColor: "error.main" } } }}>
      <DialogTitle id="name-request-title" sx={{ display: "flex", alignItems: "center", gap: 1 }}>
        <ErrorOutlined color="error" />
        A new coding agent named itself “{holder.name}”
      </DialogTitle>
      <DialogContent>
        <Alert id="name-request-danger" severity="error" icon={false} sx={{ mb: 2 }}>
          An agent named “{holder.name}” already exists and is not connected. Refuse unless you meant this new session to use that name.
        </Alert>
        <Stack direction={{ xs: "column", sm: "row" }} spacing={2}>
          <Details title={`The old “${holder.name}”, last connection`} details={holder.details} />
          <Details title="The new agent" details={asker} />
        </Stack>
        <Stack spacing={1} sx={{ mt: 2 }}>
          <Choice tone="safe" autoFocus label="Refuse" consequence={`Both agents stay as they are. The new agent can only name itself.`} onClick={() => answer(NameRequestAnswer.Refuse)} />
          <Choice
            tone="danger"
            label={`Archive the old “${holder.name}” and give its name to the new agent`}
            consequence="The old agent leaves use; threads still waiting for its answer come back to you to assign again. The new agent starts fresh, with none of the old agent's work."
            onClick={() => answer(NameRequestAnswer.Archive)}
          />
          <Choice
            tone="gravest"
            label={`Make the new agent the same “${holder.name}”…`}
            consequence={`Choose this only if the new session is “${holder.name}” itself. The new session keeps the id, threads and all the work of “${holder.name}”; its old session becomes a new agent if it connects again.`}
            onClick={() => setConfirmingGoOn(true)}
          />
        </Stack>
      </DialogContent>
    </Dialog>
  );
}

/** The second confirmation before a new session goes on as a coding agent not connected, saying what that means; going back is the default. */
function GoOnAsConfirmation({ holder, onBack, onConfirm }: { holder: AgentView; onBack: () => void; onConfirm: () => void }) {
  return (
    <Dialog open aria-labelledby="go-on-as-title" aria-describedby="go-on-as-consequences" onClose={onBack} slotProps={{ paper: { sx: { borderTop: 6, borderColor: "error.main" } } }}>
      <DialogTitle id="go-on-as-title" sx={{ display: "flex", alignItems: "center", gap: 1 }}>
        <ErrorOutlined color="error" />
        Make the new session “{holder.name}”?
      </DialogTitle>
      <DialogContent>
        <Box component="ul" id="go-on-as-consequences" sx={{ m: 0, pl: 2.5, "& li": { mb: 1 } }}>
          <Typography component="li">The new session becomes “{holder.name}”. It gets the id, threads and all the work of “{holder.name}”.</Typography>
          <Typography component="li">It does not have the old session&apos;s conversation. It knows only what the project holds and what you tell it.</Typography>
          <Typography component="li">If the old session connects again, it is a new agent with no name.</Typography>
          <Typography component="li">If the new session is really a different agent, its work is done under the name “{holder.name}”.</Typography>
          <Typography component="li" sx={{ fontWeight: 600 }}>
            This cannot be undone.
          </Typography>
        </Box>
      </DialogContent>
      <DialogActions>
        <Button variant="contained" autoFocus onClick={onBack}>
          Go back
        </Button>
        <Button color="error" variant="outlined" sx={{ borderWidth: 2, "&:hover": { borderWidth: 2 } }} onClick={onConfirm}>
          Make it “{holder.name}”
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/** How much harm an answer can do: none, a lot, or the most the prompt offers. */
type ChoiceTone = "safe" | "danger" | "gravest";

const CHOICE_LOOKS: Record<ChoiceTone, { variant: "contained" | "outlined"; color: "primary" | "warning" | "error"; icon: ReactNode; border: number }> = {
  safe: { variant: "contained", color: "primary", icon: <Block />, border: 1 },
  danger: { variant: "outlined", color: "warning", icon: <WarningAmber />, border: 1 },
  gravest: { variant: "outlined", color: "error", icon: <ErrorOutlined />, border: 2 },
};

/**
 * One answer of a prompt, as a full-width button with its tone's icon and
 * what it leads to under its label: the safe one filled; a harmful one
 * outlined in warning orange, the gravest in red with a thicker border. The
 * text keeps the text color, so it reads on any background, and keyboard
 * focus shows as a ring.
 */
function Choice({ tone, label, consequence, autoFocus, onClick }: { tone: ChoiceTone; label: string; consequence: string; autoFocus?: boolean; onClick: () => void }) {
  const look = CHOICE_LOOKS[tone];
  return (
    <Button
      fullWidth
      disableFocusRipple
      autoFocus={autoFocus}
      onClick={onClick}
      variant={look.variant}
      color={look.color}
      startIcon={look.icon}
      sx={{
        justifyContent: "flex-start",
        textAlign: "left",
        textTransform: "none",
        py: 1,
        px: 2,
        borderWidth: look.border,
        "&:hover": { borderWidth: look.border },
        "&.Mui-focusVisible": { outline: 2, outlineColor: "primary.main", outlineOffset: 2 },
        "& .MuiButton-startIcon": { alignSelf: "flex-start", mt: 0.25 },
      }}
    >
      <Stack sx={{ color: look.variant === "contained" ? "inherit" : "text.primary" }}>
        <Typography variant="subtitle2" component="span" sx={{ fontWeight: 700 }}>
          {label}
        </Typography>
        <Typography variant="body2" component="span">
          {consequence}
        </Typography>
      </Stack>
    </Button>
  );
}

function Details({ title, details }: { title: string; details: ConnectionDetails | null }) {
  return (
    <Box sx={{ flex: 1, minWidth: 0 }}>
      <Typography variant="subtitle2">{title}</Typography>
      <DialogContentText component="ul" sx={{ m: 0, pl: 2 }}>
        {detailLines(details).map((line) => (
          <li key={line}>{line}</li>
        ))}
      </DialogContentText>
    </Box>
  );
}
