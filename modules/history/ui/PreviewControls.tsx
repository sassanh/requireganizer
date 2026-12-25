"use client";

import { Close, KeyboardArrowDown, KeyboardArrowUp } from "@mui/icons-material";
import { Button, Chip, IconButton, Stack } from "@mui/material";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef } from "react";

import { ActionTooltip } from "actions/ActionHint";
import { closePreviewShortcut, nextMarkShortcut, previousMarkShortcut } from "actions/actions";
import { notifyFailure } from "components/notices";
import { scopeRankOf, type PreviewTarget, type UnitPlace } from "history";
import { isEditableTarget, isOverlayTarget, type ShortcutBinding, useShortcut } from "hooks/shortcuts";
import { requestPlace, shownFocus } from "lib/placeRequests";
import { previewHref } from "lib/routes";
import { scopeIdsInPageOrder } from "modules";
import { useProject } from "projectContext";

import { DifferenceFromNowOverlay } from "./DifferenceList";
import { adjacentMark, previewMarksOf, shownWithRemoved } from "./previewMarks";


const PREVIEW_LABELS: Record<PreviewTarget["kind"], string> = {
  step: "Preview after a step, read only",
  start: "Preview before these steps, read only",
  "restore point": "Preview of a restore point, read only",
};

/**
 * While an earlier state is previewed: which state the page shows, how many
 * marks it has, and ways to move between them, to go to the step or
 * restore the restore point, and to close the preview, by keyboard as well as by pointer.
 */
export default function PreviewControls() {
  const { preview, modules, moduleStore, goTo, restoreToRestorePoint } = useProject();
  const router = useRouter();
  const pathname = usePathname();

  const close = useCallback(() => {
    router.push(previewHref(pathname, window.location.search, null), { scroll: false });
  }, [router, pathname]);

  const moveToMark = useCallback(
    (direction: 1 | -1) => {
      if (preview == null) return;
      const rankOf = scopeRankOf(scopeIdsInPageOrder(modules.map(({ id }) => id)));
      // Each mark and the focus by where the preview shows it: one register's units, with those it would remove, then its threads on removed units.
      const registerOrders = new Map<string, string[]>();
      const registerOrder = (scopeId: string, register: string) => {
        const key = `${scopeId} ${register}`;
        let order = registerOrders.get(key);
        if (order == null) {
          const marks = previewMarksOf(preview.difference, scopeId);
          const shown = moduleStore(scopeId)?.unitsInShownOrder(register).map(({ unitId }) => unitId) ?? [];
          order = [...shownWithRemoved(shown, marks.removed(register)), ...marks.threads(register).map(({ unitId }) => unitId)];
          registerOrders.set(key, order);
        }
        return order;
      };
      const positionOf = (place: UnitPlace) => registerOrder(place.scopeId, place.register).indexOf(place.unitId);
      const mark = adjacentMark(preview.difference, shownFocus(), direction, rankOf, positionOf);
      if (mark != null) requestPlace({ scopeId: mark.scopeId, register: mark.register, unitId: mark.unitId });
    },
    [preview, modules, moduleStore],
  );

  const bindings = useMemo<ShortcutBinding[]>(() => {
    const when = (event: KeyboardEvent) => !isEditableTarget(event.target) && !isOverlayTarget(event.target);
    return [
      { id: "next-mark", ...nextMarkShortcut, when, action: () => moveToMark(1) },
      { id: "previous-mark", ...previousMarkShortcut, when, action: () => moveToMark(-1) },
      { id: "close-preview", ...closePreviewShortcut, when, action: close },
    ];
  }, [moveToMark, close]);
  useShortcut(bindings[0]!);
  useShortcut(bindings[1]!);
  useShortcut(bindings[2]!);

  /** The previewed state to bring back once the page shows the project now, since nothing changes the project while an earlier state shows in its place. */
  const toBringBack = useRef<PreviewTarget | null>(null);
  useEffect(() => {
    const target = toBringBack.current;
    if (target == null || preview != null) return;
    toBringBack.current = null;
    const request = target.kind === "restore point" ? restoreToRestorePoint(target.id) : goTo(target);
    request.catch((error: unknown) =>
      notifyFailure(error, target.kind === "restore point" ? "Could not restore it." : "Could not go to it."),
    );
  }, [preview, goTo, restoreToRestorePoint]);

  if (preview == null) return null;
  const { target, difference } = preview;
  const bringBack = () => {
    toBringBack.current = target;
    close();
  };
  const marks = difference.units.length + difference.threads.length;
  const markCount = difference.same ? "Same as now" : marks === 0 ? "Differs from now only in its modules" : `${marks} ${marks === 1 ? "difference" : "differences"}`;
  return (
    <Stack direction="row" sx={{ alignItems: "center", gap: 1, flexShrink: 0 }}>
      <Chip color="warning" label={PREVIEW_LABELS[target.kind]} />
      <DifferenceFromNowOverlay target={target}>
        <Chip variant="outlined" label={markCount} tabIndex={0} />
      </DifferenceFromNowOverlay>
      <ActionTooltip name="Previous difference" shortcut={previousMarkShortcut}>
        <span>
          <IconButton aria-label="Previous difference" disabled={marks === 0} onClick={() => moveToMark(-1)}>
            <KeyboardArrowUp />
          </IconButton>
        </span>
      </ActionTooltip>
      <ActionTooltip name="Next difference" shortcut={nextMarkShortcut}>
        <span>
          <IconButton aria-label="Next difference" disabled={marks === 0} onClick={() => moveToMark(1)}>
            <KeyboardArrowDown />
          </IconButton>
        </span>
      </ActionTooltip>
      <Button size="small" variant="contained" color="warning" onClick={bringBack}>
        {target.kind === "restore point" ? "Restore" : "Go to"}
      </Button>
      <ActionTooltip name="Close the preview" shortcut={closePreviewShortcut}>
        <IconButton aria-label="Close the preview" onClick={close}>
          <Close />
        </IconButton>
      </ActionTooltip>
    </Stack>
  );
}
