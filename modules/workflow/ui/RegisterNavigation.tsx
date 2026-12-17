"use client";

import { CheckCircle, Lock, RadioButtonUnchecked, Timelapse } from "@mui/icons-material";
import { Box, Divider, LinearProgress, List, ListItemButton, ListSubheader, Stack, Tooltip, Typography } from "@mui/material";
import { observer } from "mobx-react-lite";

import { VISUALLY_HIDDEN } from "components/visuallyHidden";

import type { RegisterSummary } from "../module";
import type { RegisterProgress } from "../units";
import { REGISTER_PROGRESS_LABELS } from "../units";
import { useWorkflowView } from "./context";
import { useIdleSince } from "./frameSchedule";
import { type SignatureState, registerSignatureState } from "./signatureState";
import { useWaitsForSpecOwner, useWorkflowSlots } from "./slots";

const PROGRESS_ICONS: Record<RegisterProgress, typeof CheckCircle> = {
  empty: RadioButtonUnchecked,
  "in-progress": Timelapse,
  complete: CheckCircle,
};

/** The colour a register's progress icon shows its state in, as a unit's card edge does. */
const STATE_ICON_COLORS: Record<SignatureState, "action" | "warning" | "success"> = {
  approved: "success",
  signable: "warning",
  "not-signable": "action",
};

/**
 * One register to choose: its label and what a preview marks in it, then,
 * once known, its approvals and, for a stage, its state: whether it is
 * closed and how far it has come.
 */
function RegisterButton({
  register,
  selected,
  onSelect,
  summary,
}: {
  register: string;
  selected: string;
  onSelect: (register: string) => void;
  summary: RegisterSummary | null;
}) {
  const { module, workflow, preview } = useWorkflowView();
  const waitsForSpecOwner = useWaitsForSpecOwner();
  const isSelected = register === selected;
  const marked = preview?.count(register) ?? 0;
  const waitingThreads = summary == null ? 0 : module.threadsOfRegister(register).filter(waitsForSpecOwner).length;
  // Only a stage shows its state as a mark: the registers before the stages have no state to show.
  const ProgressIcon = summary == null || !workflow.isStage(register) ? null : PROGRESS_ICONS[summary.progress];
  return (
    <ListItemButton
      selected={isSelected}
      aria-current={isSelected ? "page" : undefined}
      onClick={() => onSelect(register)}
      sx={{ borderRadius: 1, mb: 0.5, alignItems: "stretch", flexDirection: "column", gap: 0.5, borderLeft: 3, borderColor: isSelected ? "primary.light" : "transparent" }}
    >
      <Stack direction="row" sx={{ alignItems: "center", gap: 1 }}>
        <Typography variant="subtitle2" sx={{ flexGrow: 1, fontWeight: isSelected ? 700 : 500 }}>
          {workflow.register(register).label}
        </Typography>
        {waitingThreads > 0 && (
          <Tooltip title={`${waitingThreads} ${waitingThreads === 1 ? "thread waits" : "threads wait"} for you`}>
            <Box
              component="span"
              sx={{ minWidth: 20, px: 0.75, borderRadius: 10, bgcolor: "warning.main", color: "warning.contrastText", fontSize: 12, lineHeight: "20px", textAlign: "center" }}
            >
              {waitingThreads}
            </Box>
          </Tooltip>
        )}
        {marked > 0 && (
          <Tooltip title="What bringing this state back would add, change or remove here">
            <Box
              component="span"
              aria-label={`${marked} marked`}
              sx={{ minWidth: 20, px: 0.75, borderRadius: 10, bgcolor: "info.main", color: "info.contrastText", fontSize: 12, lineHeight: "20px", textAlign: "center" }}
            >
              {marked}
            </Box>
          </Tooltip>
        )}
        {summary?.open === false && (
          <Tooltip title="Closed until the stages it builds on are complete">
            <Lock fontSize="small" color="disabled" />
          </Tooltip>
        )}
        {summary != null && ProgressIcon != null && (
          <Tooltip title={REGISTER_PROGRESS_LABELS[summary.progress]}>
            <ProgressIcon fontSize="small" color={STATE_ICON_COLORS[registerSignatureState(summary)]} />
          </Tooltip>
        )}
      </Stack>
      {summary != null && (
        <>
          <Stack direction="row" sx={{ alignItems: "center", gap: 1 }}>
            <LinearProgress
              variant="determinate"
              value={summary.total === 0 ? 0 : (summary.approved / summary.total) * 100}
              color={summary.progress === "complete" ? "success" : "primary"}
              sx={{ flexGrow: 1, height: 6, borderRadius: 3 }}
              aria-label={`${summary.approved} of ${summary.total} approved`}
            />
            <Typography variant="caption" color="text.secondary" sx={{ minWidth: 44, textAlign: "right" }}>
              {summary.approved}/{summary.total}
            </Typography>
          </Stack>
          <Box component="span" sx={VISUALLY_HIDDEN}>
            {summary.open == null ? "" : `${summary.open ? "Open" : "Closed"} · `}{REGISTER_PROGRESS_LABELS[summary.progress]}
          </Box>
        </>
      )}
    </ListItemButton>
  );
}

/**
 * Every register with its approvals, for a stage also its state, open or
 * closed, and whether the module is complete, naming on hover the registers
 * that are not: first the registers that are
 * not stages, such as the domain model, then, under a heading, the stages.
 * A preview shows its registers first and their state once the page is
 * idle: working it out derives every unit of every register.
 */
const RegisterNavigation = observer(function RegisterNavigation({
  selected,
  onSelect,
}: {
  selected: string;
  onSelect: (register: string) => void;
}) {
  const { module, workflow, preview } = useWorkflowView();
  const alone = useWorkflowSlots().shownAlone?.units ?? null;
  const stateShown = useIdleSince(preview == null ? null : module);
  const summaries = stateShown ? workflow.registerIds.map((register) => module.registerSummary(register)) : null;
  const summaryOf = new Map(summaries?.map((summary) => [summary.register, summary]));
  const needsAttention = summaries?.filter(({ open, progress }) => open !== false && progress !== "complete") ?? [];
  const holdsSignable = summaries?.some((summary) => registerSignatureState(summary) === "signable") === true;
  // While units are shown alone, a register showing none of them goes, unless it is the one shown.
  const shown = workflow.registerIds.filter((register) => alone == null || register === selected || module.registerUnits(register).some(({ unitId }) => alone.has(unitId)));
  const others = shown.filter((register) => !workflow.isStage(register));
  const stages = shown.filter((register) => workflow.isStage(register));
  const button = (register: string) => <RegisterButton key={register} register={register} selected={selected} onSelect={onSelect} summary={summaryOf.get(register) ?? null} />;
  return (
    <Stack sx={{ width: 280, flexShrink: 0, gap: 1, p: 1.5, overflowY: "auto" }}>
      {summaries != null && (
        // Which registers are not complete shows on hover: their own marks below show it already, but one may be scrolled out of sight.
        <Tooltip describeChild placement="bottom-start" title={needsAttention.length === 0 ? "" : `Not complete: ${needsAttention.map(({ register }) => workflow.register(register).label).join(", ")}`}>
          <Stack
            direction="row"
            sx={{ alignItems: "center", gap: 1, p: 1, borderRadius: 1, bgcolor: (theme) => (module.isComplete ? theme.alpha(theme.vars.palette.success.main, 0.16) : theme.vars.palette.action.hover) }}
          >
            {module.isComplete ? <CheckCircle color="success" /> : <Timelapse color={holdsSignable ? "warning" : "action"} />}
            <Typography variant="subtitle2">{module.isComplete ? "Every register is complete" : "Not every register is complete"}</Typography>
          </Stack>
        </Tooltip>
      )}
      {others.length > 0 && <List disablePadding>{others.map(button)}</List>}
      {others.length > 0 && stages.length > 0 && <Divider />}
      {stages.length > 0 && (
        <List
          disablePadding
          aria-label="Stages"
          subheader={
            others.length > 0 ? (
              <ListSubheader disableSticky disableGutters sx={{ px: 1, bgcolor: "transparent", lineHeight: "28px", typography: "overline", color: "text.secondary" }}>
                Stages
              </ListSubheader>
            ) : undefined
          }
        >
          {stages.map(button)}
        </List>
      )}
    </Stack>
  );
});

export default RegisterNavigation;
