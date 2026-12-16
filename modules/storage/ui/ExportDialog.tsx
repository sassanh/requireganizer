"use client";

import {
  Alert,
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControl,
  FormControlLabel,
  FormHelperText,
  FormLabel,
  Radio,
  RadioGroup,
  Stack,
  Switch,
  ToggleButton,
  ToggleButtonGroup,
} from "@mui/material";
import { useState } from "react";

import type { ListedRestorePoint } from "history";
import { getUserFacingErrorMessage } from "lib/errors";
import { useProject } from "projectContext";
import { DEFAULT_EXPORT_OPTIONS, type ExportOptions, SPEC_ONLY_EXPORT_OPTIONS } from "storage";

type ThreadsChoice = "all" | "open" | "none";

/** The profiles that set every option at once: the whole project, or the spec alone, free of anything personal. */
const PROFILES = {
  everything: { label: "Include everything", options: DEFAULT_EXPORT_OPTIONS },
  spec: { label: "Drop personal information", options: SPEC_ONLY_EXPORT_OPTIONS },
} as const satisfies Record<string, { label: string; options: ExportOptions }>;

type Profile = keyof typeof PROFILES;

/** Options as a profile is matched against them: a setting another leaves unread counts as its default. */
function comparable(options: ExportOptions): string {
  const threads = options.threads === "none" ? "none" : [options.threads.which, options.threads.withTimes];
  const unsignedChanges = options.signatures === "none" ? options.unsignedChanges : DEFAULT_EXPORT_OPTIONS.unsignedChanges;
  return JSON.stringify([threads, options.signatures, unsignedChanges, options.history, options.agents]);
}

/** The profile options match; null for options of neither, set one by one. */
function profileOf(options: ExportOptions): Profile | null {
  return (Object.keys(PROFILES) as Profile[]).find((profile) => comparable(PROFILES[profile].options) === comparable(options)) ?? null;
}

/**
 * Export the open project, or one of its restore points, to a file import
 * accepts, choosing which threads, signatures and item history it holds,
 * and whether it holds the agents, one by one or all at once by a profile:
 * everything, or the spec alone with nothing personal. It starts at the
 * whole project, threads, signatures and history with their times, and the
 * agents. Mounted per export, so every export starts there.
 */
export default function ExportDialog({
  restorePoint,
  onClose,
}: {
  /** The restore point to export; the project as it is now when absent. */
  restorePoint?: ListedRestorePoint;
  onClose: () => void;
}) {
  const { exportProject } = useProject();
  const defaults = DEFAULT_EXPORT_OPTIONS.threads;
  const [threads, setThreads] = useState<ThreadsChoice>(defaults === "none" ? "none" : defaults.which);
  const [threadTimes, setThreadTimes] = useState(defaults === "none" || defaults.withTimes);
  const [signatures, setSignatures] = useState<ExportOptions["signatures"]>(DEFAULT_EXPORT_OPTIONS.signatures);
  const [unsignedChanges, setUnsignedChanges] = useState<ExportOptions["unsignedChanges"]>(DEFAULT_EXPORT_OPTIONS.unsignedChanges);
  const [history, setHistory] = useState<ExportOptions["history"]>(DEFAULT_EXPORT_OPTIONS.history);
  const [agents, setAgents] = useState(DEFAULT_EXPORT_OPTIONS.agents);
  const options: ExportOptions = { threads: threads === "none" ? "none" : { which: threads, withTimes: threadTimes }, signatures, unsignedChanges, history, agents };
  const profile = profileOf(options);

  const choose = (chosen: Profile) => {
    const set = PROFILES[chosen].options;
    setThreads(set.threads === "none" ? "none" : set.threads.which);
    if (set.threads !== "none") setThreadTimes(set.threads.withTimes);
    setSignatures(set.signatures);
    setUnsignedChanges(set.unsignedChanges);
    setHistory(set.history);
    setAgents(set.agents);
  };
  const [working, setWorking] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const submit = async () => {
    setWorking(true);
    setFailure(null);
    try {
      await exportProject(options, restorePoint);
      onClose();
    } catch (error) {
      console.error("Could not export the project.", error);
      setFailure(getUserFacingErrorMessage(error, "The export failed. Try again."));
    } finally {
      setWorking(false);
    }
  };

  const title =
    restorePoint == null
      ? "Export the project"
      : `Export the restore point ${restorePoint.name == null ? "made automatically" : `“${restorePoint.name}”`} of ${new Date(restorePoint.at).toLocaleString()}`;

  return (
    <Dialog open onClose={onClose} maxWidth="xs" fullWidth>
      <DialogTitle>{title}</DialogTitle>
      <DialogContent>
        <Stack sx={{ gap: 2 }}>
          <FormControl>
            <FormLabel id="export-profile">Profile</FormLabel>
            <ToggleButtonGroup
              exclusive
              size="small"
              aria-labelledby="export-profile"
              value={profile}
              onChange={(_event, chosen: Profile | null) => {
                if (chosen != null) choose(chosen);
              }}
              sx={{ mt: 0.5 }}
            >
              {(Object.keys(PROFILES) as Profile[]).map((key) => (
                <ToggleButton key={key} value={key}>
                  {PROFILES[key].label}
                </ToggleButton>
              ))}
            </ToggleButtonGroup>
            <FormHelperText>
              {profile === "spec"
                ? "The spec alone, as it stands: no threads, signatures, history, times or agents."
                : profile === "everything"
                  ? "The whole project, every time included."
                  : "Custom: set one by one below."}
            </FormHelperText>
          </FormControl>
          <FormControl>
            <FormLabel id="export-threads">Threads</FormLabel>
            <RadioGroup
              row
              aria-labelledby="export-threads"
              value={threads}
              onChange={(event) => setThreads(event.target.value as ThreadsChoice)}
            >
              <FormControlLabel value="all" control={<Radio />} label="All" />
              <FormControlLabel value="open" control={<Radio />} label="Open only" />
              <FormControlLabel value="none" control={<Radio />} label="None" />
            </RadioGroup>
            <FormControlLabel
              disabled={threads === "none"}
              control={<Checkbox checked={threadTimes} onChange={(event) => setThreadTimes(event.target.checked)} />}
              label="With the times of messages and resolutions"
            />
          </FormControl>
          <FormControl>
            <FormLabel id="export-signatures">Signatures</FormLabel>
            <RadioGroup
              aria-labelledby="export-signatures"
              value={signatures}
              onChange={(event) => setSignatures(event.target.value as ExportOptions["signatures"])}
            >
              <FormControlLabel value="with times" control={<Radio />} label="With their times" />
              <FormControlLabel value="without times" control={<Radio />} label="Without their times" />
              <FormControlLabel value="none" control={<Radio />} label="None" />
            </RadioGroup>
            {signatures === "none" && (
              <>
                <FormHelperText>Whether something is signed is left out: importing the file reads every item, coverage and impact as signed, and removed items are out of their registers.</FormHelperText>
                <FormLabel id="export-unsigned-changes" sx={{ mt: 1 }}>
                  Items with changes not signed
                </FormLabel>
                <RadioGroup
                  aria-labelledby="export-unsigned-changes"
                  value={unsignedChanges}
                  onChange={(event) => setUnsignedChanges(event.target.value as ExportOptions["unsignedChanges"])}
                >
                  <FormControlLabel value="current" control={<Radio />} label="As they are now" />
                  <FormControlLabel value="last signed" control={<Radio />} label="As last signed, leaving out items never signed" />
                </RadioGroup>
                <FormHelperText>Either way, what the file holds reads as signed once imported.</FormHelperText>
              </>
            )}
          </FormControl>
          <FormControl>
            <FormLabel id="export-history">Item history</FormLabel>
            <RadioGroup aria-labelledby="export-history" value={history} onChange={(event) => setHistory(event.target.value as ExportOptions["history"])}>
              <FormControlLabel value="with times" control={<Radio />} label="With its times" />
              <FormControlLabel value="without times" control={<Radio />} label="Without its times" />
              <FormControlLabel value="none" control={<Radio />} label="None" />
            </RadioGroup>
          </FormControl>
          <FormControl>
            <FormLabel id="export-agents">Agents</FormLabel>
            <FormControlLabel control={<Switch checked={agents} onChange={(event) => setAgents(event.target.checked)} />} label="Include the agents" />
          </FormControl>
          {failure != null && <Alert severity="error">{failure}</Alert>}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="contained" disabled={working} onClick={() => void submit()}>
          Export
        </Button>
      </DialogActions>
    </Dialog>
  );
}
