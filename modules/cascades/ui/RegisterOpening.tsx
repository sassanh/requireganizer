"use client";

import { Box, Tooltip } from "@mui/material";
import { observer } from "mobx-react-lite";
import { type KeyboardEvent, type MouseEvent, type ReactElement, useEffect } from "react";

import { followModifier, hasModifier, useModifierHeld } from "hooks/modifierHeld";
import { requestPlace } from "lib/placeRequests";
import { useLeave } from "workflow/ui";

import type { ThreadPlace } from "../record";
import { useCascades } from "./context";
import { ALL_GROUP, groupOpenedAt, type RegisterPlace, SIGNABLE_GROUP, type StartPlace, useGoingThrough } from "./GoingThrough";

/** A way into a cascade: the group gone through, where in it, and what that is called. */
export interface WayThrough {
  groupId: string;
  at: StartPlace;
  name: string;
}

const NAMES = { [SIGNABLE_GROUP]: "Go through what you can sign there", [ALL_GROUP]: "Go through what is there" };

const TO_REGISTER = "Go to the register";

/**
 * Going through the cascade of a thread from the thread: once the overlays
 * around close, or, while that cascade is gone through already, right there.
 * It is off while another cascade is gone through.
 */
export function useGoThrough(threadId: string): { off: boolean; goneThrough: boolean; goThrough: (place: ThreadPlace, way: Pick<WayThrough, "groupId" | "at">) => void } {
  const goingThrough = useGoingThrough();
  const leave = useLeave();
  const goneThrough = goingThrough.place?.threadId === threadId;
  return {
    off: goingThrough.place != null && !goneThrough,
    goneThrough,
    goThrough: (place, { groupId, at }) => {
      if (goneThrough) {
        goingThrough.goTo(groupId, at);
        return;
      }
      leave();
      goingThrough.start(place, groupId, at);
    },
  };
}

/** What opens a register: the props of the native button it opens from. */
export interface RegisterOpeningProps {
  disabled: boolean;
  onClick: (event: MouseEvent) => void;
  onKeyDown: (event: KeyboardEvent) => void;
}

/** What a click does, in the tooltip: `name`, or, with a modifier held, going to the register. Only it renders as a modifier is pressed or let go. */
function OpeningName({ name }: { name: string }) {
  return useModifierHeld() ? TO_REGISTER : name;
}

/**
 * The one way a register is opened from a thread, by a button that
 * `children` draws, with a tooltip saying what it does: it goes through the
 * thread's cascade there, `through` where given, else at what the spec owner
 * can sign in the register, or at anything of the cascade in it. With a
 * modifier held, or where there is nothing to go through, such as in a
 * `preview`, it goes to the register itself, ending going through the
 * cascade. It is off while another cascade is gone through.
 */
export const RegisterOpening = observer(function RegisterOpening({
  place,
  at,
  through,
  preview = false,
  children,
}: {
  place: ThreadPlace;
  at: RegisterPlace;
  through?: WayThrough;
  preview?: boolean;
  children: (props: RegisterOpeningProps) => ReactElement;
}) {
  const cascades = useCascades();
  const { exit } = useGoingThrough();
  const { off, goneThrough, goThrough } = useGoThrough(place.threadId);
  const leave = useLeave();
  // Followed before the tooltip shows, so that one shown with a modifier held already says so.
  useEffect(followModifier, []);
  const groupId = through != null || preview ? null : groupOpenedAt(cascades, place, at);
  const way = through ?? (groupId == null ? null : { groupId, at, name: NAMES[groupId] });
  const open = (toRegister: boolean) => {
    if (way != null && !toRegister) {
      goThrough(place, way);
      return;
    }
    leave();
    if (goneThrough) exit();
    // As an item named in the thread does, it stays in the preview the thread shows in.
    requestPlace({ scopeId: at.scopeId, register: at.register, unitId: null }, { leavePreview: !preview });
  };
  return (
    <Tooltip title={way == null ? TO_REGISTER : off ? way.name : <OpeningName name={way.name} />} disableInteractive>
      {/* A disabled button shows no tooltip of its own. */}
      <Box component="span" sx={{ display: "flex", minWidth: 0 }}>
        {children({
          disabled: off,
          onClick: (event) => open(hasModifier(event)),
          onKeyDown: (event) => {
            if (event.key !== "Enter") return;
            // Enter alone is a click; with Cmd or Ctrl, on a Mac too, it is the thread's send key.
            const sends = event.metaKey || event.ctrlKey;
            if (!sends && !hasModifier(event)) return;
            event.preventDefault();
            if (!sends) open(true);
          },
        })}
      </Box>
    </Tooltip>
  );
});
