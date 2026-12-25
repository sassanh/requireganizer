import { CheckCircle, ErrorOutlined, RadioButtonUnchecked } from "@mui/icons-material";
import {
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  LinearProgress,
  Stack,
  Typography,
} from "@mui/material";

import type { ImportProgress, ProjectIdentity } from "lib/projectStorage";

/** Where one step of an import stands. */
type StepState = "waiting" | "running" | "done" | "failed";

/** An import under way or ended. */
export interface StartedImport {
  progress: ImportProgress;
  /** Why it failed; null while it has not. */
  error: string | null;
  /** The project made, once every step is done. */
  created: ProjectIdentity | null;
}

/** One step of an import, with its mark: waiting, under way, done or failed, and why it failed. */
function ImportStep({
  label,
  state,
  fraction,
  error,
}: {
  label: string;
  state: StepState;
  /** The share done, for a step that can tell it; an indicator that turns, for one that cannot. */
  fraction?: number;
  /** Why it failed, shown on the step that did. */
  error: string | null;
}) {
  const percent = fraction == null ? null : Math.round(fraction * 100);
  return (
    <Stack sx={{ gap: 0.5 }}>
      <Stack direction="row" sx={{ alignItems: "center", gap: 1.5 }}>
        {state === "done" ? (
          <CheckCircle color="success" aria-label="Done" />
        ) : state === "failed" ? (
          <ErrorOutlined color="error" aria-label="Failed" />
        ) : state === "running" ? (
          <CircularProgress
            size={22}
            aria-label={`${label} under way`}
            {...(percent == null ? {} : { variant: "determinate" as const, value: percent })}
          />
        ) : (
          <RadioButtonUnchecked sx={{ color: "text.disabled" }} aria-label="Waiting" />
        )}
        <Typography sx={{ color: state === "waiting" ? "text.secondary" : "text.primary" }}>
          {state === "running" && percent != null ? `${label}… ${percent}%` : state === "running" ? `${label}…` : label}
        </Typography>
      </Stack>
      {state === "running" && percent != null && (
        <LinearProgress variant="determinate" value={percent} sx={{ ml: 4.5 }} />
      )}
      {state === "failed" && error != null && (
        <Typography variant="body2" sx={{ color: "error.main", ml: 4.5 }}>
          {error}
        </Typography>
      )}
    </Stack>
  );
}

/** The dialog an import shows once it started: its steps, then the project to open once all are done. */
export default function ImportProgressDialog({
  name,
  started: { progress, error, created },
  onClose,
  onOpen,
}: {
  name: string;
  started: StartedImport;
  onClose: () => void;
  onOpen: (project: ProjectIdentity) => void;
}) {
  const running = error == null && created == null;
  const { fileSent, built, attachmentsSent } = progress;
  const steps: { label: string; done: boolean; fraction?: number }[] = [
    { label: "Uploading the file", done: fileSent >= 1, fraction: fileSent },
    { label: "Building the project", done: built },
    ...(attachmentsSent == null ? [] : [{ label: "Uploading the attachments", done: created != null, fraction: attachmentsSent }]),
  ];
  // The steps run one after another, so the first one not done is under way, or failed.
  const current = steps.findIndex(({ done }) => !done);
  const stateOf = (index: number): StepState => (steps[index]!.done ? "done" : index !== current ? "waiting" : error == null ? "running" : "failed");
  return (
    <Dialog open onClose={running ? undefined : onClose} fullWidth maxWidth="sm">
      <DialogTitle>{`Importing “${name}”`}</DialogTitle>
      <DialogContent>
        <Stack sx={{ gap: 2, mt: 1 }}>
          {steps.map(({ label, fraction }, index) => (
            <ImportStep key={label} label={label} state={stateOf(index)} fraction={fraction} error={error} />
          ))}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={running}>
          Close
        </Button>
        {created != null && (
          <Button variant="contained" onClick={() => onOpen(created)}>
            Open Project
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
}
