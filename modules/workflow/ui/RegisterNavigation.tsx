"use client";

import { CheckCircle, Lock, RadioButtonUnchecked, Timelapse } from "@mui/icons-material";
import { Box, Divider, LinearProgress, List, ListItemButton, ListSubheader, Stack, Tooltip, Typography } from "@mui/material";
import { observer } from "mobx-react-lite";
import type { ReactElement } from "react";

import { VISUALLY_HIDDEN } from "components/visuallyHidden";
import { capitalized } from "utilities";

import type { RegisterSummary } from "../module";
import type { RegisterProgress } from "../units";
import { REGISTER_PROGRESS_LABELS } from "../units";
import AttentionDot from "./AttentionDot";
import { useWorkflowView } from "./context";
import { useIdleSince } from "./frameSchedule";
import { HOLDS_SIGNABLE_LABEL, type SignatureState, registerSignatureState } from "./signatureState";
import { useWorkflowSlots } from "./slots";
import { useTooltipOpen } from "./tooltip";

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
 * closed and how far it has come, in the color of a signable unit while it
 * holds one. A register that is not a stage shows a dot for that instead,
 * in the color of the Sign button.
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
  const { workflow, preview } = useWorkflowView();
  const { registerBadge } = useWorkflowSlots();
  const isSelected = register === selected;
  const marked = preview?.count(register) ?? 0;
  /** What shows the state of a stage, in its icons, the color of its bar and the words read out; null for any other register, which shows none. */
  const state =
    summary == null || !workflow.isStage(register)
      ? null
      : { open: summary.open === true, complete: summary.progress === "complete", label: REGISTER_PROGRESS_LABELS[summary.progress], Icon: PROGRESS_ICONS[summary.progress], color: STATE_ICON_COLORS[registerSignatureState(summary)] };
  const holdsSignable = summary != null && state == null && registerSignatureState(summary) === "signable";
  return (
    <ListItemButton
      selected={isSelected}
      aria-current={isSelected ? "page" : undefined}
      // A click in what opens over the page from the button, such as a list of threads, is not on the button.
      onClick={(event) => {
        if (event.currentTarget.contains(event.target as Node)) onSelect(register);
      }}
      sx={{ borderRadius: 1, mb: 0.5, alignItems: "stretch", flexDirection: "column", gap: 0.5, borderLeft: 3, borderColor: isSelected ? "primary.light" : "transparent" }}
    >
      <Stack direction="row" sx={{ alignItems: "center", gap: 1 }}>
        <Typography variant="subtitle2" sx={{ flexGrow: 1, fontWeight: isSelected ? 700 : 500 }}>
          {workflow.register(register).label}
        </Typography>
        {registerBadge?.({ register, preview: preview != null })}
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
        {state?.open === false && (
          <Tooltip title="Closed until the stages it builds on are complete">
            <Lock fontSize="small" color="disabled" />
          </Tooltip>
        )}
        {state != null && (
          <Tooltip title={state.label}>
            <state.Icon fontSize="small" color={state.color} />
          </Tooltip>
        )}
        {holdsSignable && (
          <Tooltip title={capitalized(HOLDS_SIGNABLE_LABEL)}>
            <AttentionDot label={HOLDS_SIGNABLE_LABEL} color="primary" />
          </Tooltip>
        )}
      </Stack>
      {summary != null && (
        <>
          <Stack direction="row" sx={{ alignItems: "center", gap: 1 }}>
            <LinearProgress
              variant="determinate"
              value={summary.total === 0 ? 0 : (summary.approved / summary.total) * 100}
              color={state?.complete === true ? "success" : "primary"}
              sx={{ flexGrow: 1, height: 6, borderRadius: 3 }}
              aria-label={`${summary.approved} of ${summary.total} approved`}
            />
            <Typography variant="caption" color="text.secondary" sx={{ minWidth: 44, textAlign: "right" }}>
              {summary.approved}/{summary.total}
            </Typography>
          </Stack>
          {state != null && (
            <Box component="span" sx={VISUALLY_HIDDEN}>
              {state.open ? "Open" : "Closed"} · {state.label}
            </Box>
          )}
        </>
      )}
    </ListItemButton>
  );
}

/** Names the registers that are not complete while its child, which says that some are not, is pointed at or focused by keyboard. */
function IncompleteRegisters({ labels, children }: { labels: readonly string[]; children: ReactElement }) {
  return (
    <Tooltip {...useTooltipOpen()} describeChild placement="bottom-start" title={`Not complete: ${labels.join(", ")}`}>
      {children}
    </Tooltip>
  );
}

/**
 * Every register with its approvals, for a stage also its state, open or
 * closed, and whether the module is complete, naming on hover and on
 * keyboard focus the registers that are not: first the registers that are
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
  const completeness = (
    <Stack
      direction="row"
      // With no register to name there is nothing to ask, so it takes no focus.
      tabIndex={needsAttention.length === 0 ? undefined : 0}
      sx={{
        alignItems: "center",
        gap: 1,
        p: 1,
        borderRadius: 1,
        bgcolor: (theme) => (module.isComplete ? theme.alpha(theme.vars.palette.success.main, 0.16) : theme.vars.palette.action.hover),
        outline: "none",
        "&:focus-visible": { boxShadow: (theme) => `0 0 0 2px ${theme.vars.palette.primary.main}` },
      }}
    >
      {module.isComplete ? <CheckCircle color="success" /> : <Timelapse color={holdsSignable ? "warning" : "action"} />}
      <Typography variant="subtitle2">{module.isComplete ? "Every register is complete" : "Not every register is complete"}</Typography>
    </Stack>
  );
  const button = (register: string) => <RegisterButton key={register} register={register} selected={selected} onSelect={onSelect} summary={summaryOf.get(register) ?? null} />;
  return (
    <Stack sx={{ width: 280, flexShrink: 0, gap: 1, p: 1.5, overflowY: "auto" }}>
      {/* Below, only a stage shows whether it is complete by a mark, and any register may be scrolled out of sight. */}
      {summaries != null &&
        (needsAttention.length === 0 ? completeness : <IncompleteRegisters labels={needsAttention.map(({ register }) => workflow.register(register).label)}>{completeness}</IncompleteRegisters>)}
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
