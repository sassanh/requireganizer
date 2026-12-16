"use client";

import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormHelperText,
  MenuItem,
  Select,
  Stack,
  Switch,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from "@mui/material";
import { type ReactNode, useId, useState } from "react";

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

/** One setting on a row of its own: its name on the left, its control on the right, dimmed while it does not apply. */
function SettingRow({ label, disabled = false, control }: { label: string; disabled?: boolean; control: (labelId: string) => ReactNode }) {
  const labelId = useId();
  return (
    <Stack direction="row" sx={{ alignItems: "center", justifyContent: "space-between", gap: 2, minHeight: 40 }}>
      <Typography id={labelId} variant="body2" color={disabled ? "text.disabled" : "text.primary"}>
        {label}
      </Typography>
      {control(labelId)}
    </Stack>
  );
}

/** A setting with a few choices, each named by its label. */
function ChoiceRow<Value extends string>({
  label,
  value,
  choices,
  onChange,
  disabled = false,
}: {
  label: string;
  value: Value;
  choices: readonly (readonly [Value, string])[];
  onChange: (value: Value) => void;
  disabled?: boolean;
}) {
  return (
    <SettingRow
      label={label}
      disabled={disabled}
      control={(labelId) => (
        <Select size="small" labelId={labelId} value={value} disabled={disabled} onChange={(event) => onChange(event.target.value as Value)} sx={{ minWidth: 180 }}>
          {choices.map(([choice, choiceLabel]) => (
            <MenuItem key={choice} value={choice}>
              {choiceLabel}
            </MenuItem>
          ))}
        </Select>
      )}
    />
  );
}

/** A setting that is on or off. */
function SwitchRow({ label, checked, onChange, disabled = false }: { label: string; checked: boolean; onChange: (checked: boolean) => void; disabled?: boolean }) {
  return (
    <SettingRow
      label={label}
      disabled={disabled}
      control={(labelId) => <Switch checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} slotProps={{ input: { "aria-labelledby": labelId } }} />}
    />
  );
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
        <Stack sx={{ gap: 0.5 }}>
          <ToggleButtonGroup
            exclusive
            fullWidth
            size="small"
            aria-label="Profile"
            value={profile}
            onChange={(_event, chosen: Profile | null) => {
              if (chosen != null) choose(chosen);
            }}
          >
            {(Object.keys(PROFILES) as Profile[]).map((key) => (
              <ToggleButton key={key} value={key}>
                {PROFILES[key].label}
              </ToggleButton>
            ))}
          </ToggleButtonGroup>
          <FormHelperText sx={{ mx: 0, mb: 1 }}>
            {profile === "spec"
              ? "The spec alone, as it stands: no threads, signatures, history, times or agents."
              : profile === "everything"
                ? "The whole project, every time included."
                : "Custom: set one by one below."}
          </FormHelperText>
          <ChoiceRow<ThreadsChoice>
            label="Threads"
            value={threads}
            onChange={setThreads}
            choices={[
              ["all", "All"],
              ["open", "Open only"],
              ["none", "None"],
            ]}
          />
          <SwitchRow label="Times of messages and resolutions" checked={threadTimes} onChange={setThreadTimes} disabled={threads === "none"} />
          <ChoiceRow<ExportOptions["signatures"]>
            label="Signatures"
            value={signatures}
            onChange={setSignatures}
            choices={[
              ["with times", "With their times"],
              ["without times", "Without their times"],
              ["none", "None"],
            ]}
          />
          <ChoiceRow<ExportOptions["unsignedChanges"]>
            label="Items with changes not signed"
            value={unsignedChanges}
            onChange={setUnsignedChanges}
            disabled={signatures !== "none"}
            choices={[
              ["current", "As they are now"],
              ["last signed", "As last signed"],
            ]}
          />
          {signatures === "none" && (
            <FormHelperText sx={{ mx: 0 }}>
              Importing the file reads everything as signed, with removed items out of their registers. As last signed leaves out items never signed.
            </FormHelperText>
          )}
          <ChoiceRow<ExportOptions["history"]>
            label="Item history"
            value={history}
            onChange={setHistory}
            choices={[
              ["with times", "With its times"],
              ["without times", "Without its times"],
              ["none", "None"],
            ]}
          />
          <SwitchRow label="Agents" checked={agents} onChange={setAgents} />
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
