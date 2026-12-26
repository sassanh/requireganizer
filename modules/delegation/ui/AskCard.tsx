"use client";

import { RateReview, Refresh, Unarchive } from "@mui/icons-material";
import { Chip, Stack, Typography } from "@mui/material";
import { observer } from "mobx-react-lite";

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
 * own message, if any.
 */
const AskCard = observer(function AskCard({ ask, register, text }: { ask: Ask; register: string; text: string }) {
  const { scopes, scopeStore, shownScopeId } = useDelegation();
  const shown = scopeStore(shownScopeId);
  const registerLabel = (store: typeof shown, id: string) => (store?.workflow.isRegister(id) === true ? store.workflow.register(id).label : id);
  const Icon = ICONS[ask.kind];
  const chips: string[] = [];
  if (ask.kind === "review") {
    const { covers } = ask;
    if (covers == null) chips.push(registerLabel(shown, register));
    else {
      const store = scopeStore(covers.scopeId);
      const scopeLabel = scopes.find(({ id }) => id === covers.scopeId)?.name ?? "Product level";
      chips.push(...covers.registers.map((each) => `${registerLabel(store, each)} · ${scopeLabel}`));
    }
    const toSign = ask.toSign == null ? "" : `, ${ask.toSign} to sign`;
    chips.push(ask.units == null ? "Everything" : `What changed · ${ask.units.length} ${ask.units.length === 1 ? "unit" : "units"}${toSign}`);
  }
  if (ask.kind === "update") chips.push(registerLabel(shown, register));
  const own = ownMessageOf(text);
  return (
    <Stack spacing={0.75}>
      <Stack direction="row" sx={{ alignItems: "center", gap: 1, flexWrap: "wrap" }}>
        <Icon fontSize="small" color="primary" />
        <Typography variant="body2" sx={{ fontWeight: 600 }}>
          {TITLES[ask.kind]}
        </Typography>
        {chips.map((chip) => (
          <Chip key={chip} size="small" variant="outlined" label={chip} />
        ))}
      </Stack>
      {own !== "" && <WrittenText text={own} />}
    </Stack>
  );
});

export default AskCard;
