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

import type { ProjectIdentity } from "lib/projectStorage";

/** Where one step of an import stands. */
export type StepState = "waiting" | "running" | "done" | "failed";

/** An import under way or ended: the upload of the file to the host, then the host building the project from it. */
export interface ImportProgress {
  upload: StepState;
  /** The share of the file that has left the page. */
  uploaded: number;
  build: StepState;
  /** Why the step that failed failed. */
  error: string | null;
  /** The project made, once the host built it. */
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

/** The dialog an import shows once it started: its two steps, then the project to open once both are done. */
export default function ImportProgressDialog({
  name,
  progress,
  onClose,
  onOpen,
}: {
  name: string;
  progress: ImportProgress;
  onClose: () => void;
  onOpen: (project: ProjectIdentity) => void;
}) {
  const running = progress.upload === "running" || progress.build === "running";
  return (
    <Dialog open onClose={running ? undefined : onClose} fullWidth maxWidth="sm">
      <DialogTitle>{`Importing “${name}”`}</DialogTitle>
      <DialogContent>
        <Stack sx={{ gap: 2, mt: 1 }}>
          <ImportStep
            label="Uploading the file"
            state={progress.upload}
            fraction={progress.uploaded}
            error={progress.upload === "failed" ? progress.error : null}
          />
          <ImportStep
            label="Building the project"
            state={progress.build}
            error={progress.build === "failed" ? progress.error : null}
          />
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={running}>
          Close
        </Button>
        {progress.created != null && (
          <Button variant="contained" onClick={() => onOpen(progress.created!)}>
            Open Project
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
}
