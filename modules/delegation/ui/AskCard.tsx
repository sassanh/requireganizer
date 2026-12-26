"use client";

import { RateReview, Refresh, Unarchive } from "@mui/icons-material";
import { Chip, Stack, Typography } from "@mui/material";
import { observer } from "mobx-react-lite";

import { frontLabel, type RegisterAt, type ThreadPlace } from "cascades";
import { RegisterOpening } from "cascades/ui";
import { WrittenText } from "workflow/ui";

import type { Ask } from "../annotations";
import { ownMessageOf } from "../waiting";
import { useDelegation } from "./context";

const TITLES: Record<Ask["kind"], string> = { review: "Review request", update: "Update request", unpark: "Unpark request" };
const ICONS: Record<Ask["kind"], typeof RateReview> = { review: RateReview, update: Refresh, unpark: Unarchive };

/**
 * A message from the spec owner that asks for something besides an answer,
 * as the thread shows it in place of its text: what it asks for, as a
 * title; for a review, what it covers and whether of everything or only
 * what changed, with how many units that was and how many of them were to
 * sign when it was sent; for an update, the register; then the spec owner's
 * own message, if any. Each register opens as those of the thread's cascade
 * front do.
 */
const AskCard = observer(function AskCard({ ask, place, register, text, preview }: { ask: Ask; place: ThreadPlace; register: string; text: string; preview: boolean }) {
  const { scopes, scopeStore } = useDelegation();
  const Icon = ICONS[ask.kind];
  const registers: { at: RegisterAt; label: string }[] = [];
  const covers = ask.kind === "review" ? ask.covers : null;
  if (covers != null) {
    for (const each of covers.registers) {
      const at = { scopeId: covers.scopeId, register: each };
      registers.push({ at, label: frontLabel({ scopes, scopeStore }, at) });
    }
  } else if (ask.kind !== "unpark") {
    registers.push({ at: { scopeId: place.scopeId, register }, label: scopeStore(place.scopeId)?.workflow.registerPlaceLabel(register, null) ?? register });
  }
  const toSign = ask.kind !== "review" || ask.toSign == null ? "" : `, ${ask.toSign} to sign`;
  const own = ownMessageOf(text);
  return (
    <Stack spacing={0.75}>
      <Stack direction="row" sx={{ alignItems: "center", gap: 1, flexWrap: "wrap" }}>
        <Icon fontSize="small" color="primary" />
        <Typography variant="body2" sx={{ fontWeight: 600 }}>
          {TITLES[ask.kind]}
        </Typography>
        {registers.map(({ at, label }) => (
          <RegisterOpening key={label} place={place} at={at} preview={preview}>
            {(opening) => <Chip component="button" nativeButton size="small" color="primary" variant="outlined" label={label} {...opening} />}
          </RegisterOpening>
        ))}
        {ask.kind === "review" && (
          <Chip size="small" variant="outlined" label={ask.units == null ? "Everything" : `What changed · ${ask.units.length} ${ask.units.length === 1 ? "unit" : "units"}${toSign}`} />
        )}
      </Stack>
      {own !== "" && <WrittenText text={own} />}
    </Stack>
  );
});

export default AskCard;
