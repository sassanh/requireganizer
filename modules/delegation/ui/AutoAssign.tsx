"use client";

import { ErrorOutlined } from "@mui/icons-material";
import { Alert, Box, FormControlLabel, Stack, Switch, Tooltip } from "@mui/material";
import { observer } from "mobx-react-lite";

import { type ThreadPlace, threadKey } from "cascades";
import { frontListEmpty, useCascades } from "cascades/ui";
import { attempt } from "components/notices";
import { useThreadAllowed } from "workflow/ui";

import { MOST_AUTO_REVIEWS } from "../autoAssign";
import type { AutoAssignState } from "../record";
import { useDelegation } from "./context";

/** That auto-assign stopped in a thread, with why; null where it is on, or off without having stopped. */
function stoppedText(state: AutoAssignState | undefined): string | null {
  return state != null && "offBecause" in state ? `Auto-assign stopped. ${state.offBecause}` : null;
}

/** A small switch with its name before it and what it does as its tooltip. */
function HeadingSwitch({ label, title, checked, disabled, onChange }: { label: string; title: string; checked: boolean; disabled: boolean; onChange: (on: boolean) => void }) {
  return (
    <Tooltip title={title} disableInteractive describeChild>
      <FormControlLabel
        label={label}
        labelPlacement="start"
        disabled={disabled}
        slotProps={{ typography: { variant: "caption" } }}
        sx={{ m: 0 }}
        control={<Switch size="small" checked={checked} onChange={(event) => onChange(event.target.checked)} />}
      />
    </Tooltip>
  );
}

/**
 * The switch that turns auto-assign on or off for an open thread and, while
 * it is on, the one that has it send choices too, both usable while the spec
 * owner may act on the thread; above them, why auto-assign stopped there, if
 * it did. The switch for choices comes first, so that the other stays in
 * place as it shows and goes.
 */
export const AutoAssignSwitch = observer(function AutoAssignSwitch({ place }: { place: ThreadPlace }) {
  const { client, view } = useDelegation();
  const allowed = useThreadAllowed()(place.threadId);
  const state = view.autoAssign[threadKey(place)];
  const on = state != null && "onSince" in state ? state : null;
  const stopped = stoppedText(state);
  return (
    <Stack sx={{ alignItems: "flex-end", gap: 0.5, minWidth: 0 }}>
      {stopped != null && <Alert severity="error">{stopped}</Alert>}
      <Stack direction="row" sx={{ justifyContent: "flex-end", flexWrap: "wrap", columnGap: 1.5 }}>
        {on != null && (
          <HeadingSwitch
            label="Send choices"
            title="Off: a choice stops auto-assign, for you to make it. On: it is sent too, and left to you unless the agent already knows what you chose"
            checked={on.sendsChoices}
            disabled={!allowed}
            onChange={(send) => attempt(() => client.setSendsChoices(place.scopeId, place.threadId, send), "“Send choices” could not be changed.")}
          />
        )}
        <HeadingSwitch
          label="Auto-assign"
          title={`As agents reply, sends “Review” and “Address” for you, until a register was reviewed ${MOST_AUTO_REVIEWS} times without you`}
          checked={on != null}
          disabled={!allowed}
          onChange={(turnOn) => attempt(() => client.setAutoAssign(place.scopeId, place.threadId, turnOn), "Auto-assign could not be changed.")}
        />
      </Stack>
    </Stack>
  );
});

/** In an open thread's title bar: the sign that auto-assign stopped there, saying why, while the thread's "Cascade front" list has something left to do; nothing where it did not stop. */
export const AutoAssignStopped = observer(function AutoAssignStopped({ place }: { place: ThreadPlace }) {
  const stopped = stoppedText(useDelegation().view.autoAssign[threadKey(place)]);
  const cascades = useCascades();
  if (stopped == null || frontListEmpty(cascades, place)) return null;
  return (
    <Tooltip title={stopped}>
      <Box component="span" role="img" sx={{ display: "inline-flex", flexShrink: 0 }}>
        <ErrorOutlined color="error" fontSize="small" />
      </Box>
    </Tooltip>
  );
});
