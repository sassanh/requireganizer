"use client";

import { ArrowDropDown, RateReview } from "@mui/icons-material";
import { Alert, Button, Checkbox, FormControlLabel, Link, ListSubheader, Menu, MenuItem, Popover, Stack, TextField, Tooltip, Typography } from "@mui/material";
import { observer } from "mobx-react-lite";
import { type ReactElement, useRef, useState } from "react";

import { labelOfId } from "agents";
import { useAgents } from "agents/ui";
import { threadKey } from "cascades";
import { attempt } from "components/notices";

import { ownWorkText } from "../desk";
import type { AssignTarget, ReviewPartView, ThreadReviewView } from "../host";
import { choicesFor } from "./choices";
import { useDelegation } from "./context";

/** What a Review request asks for: everything the thread or the register is on, or what changed since it was last reviewed. */
export type ReviewOf = "everything" | "what changed";

/** A choice of the panel's agent list, by the value it is kept under. */
const NO_AGENT = "";
/** The entry of the panel's agent list that shows every other agent and the templates. */
const MORE = "more";

/** A control that cannot be used now, with a tooltip saying why; a disabled control takes no pointer, so the tooltip goes on a wrapper. */
function Why({ why, children }: { why: string | null; children: ReactElement }) {
  // Always wrapped, so a Stack's spacing never resets a child's own margin
  // (a checkbox row's negative left margin), with or without a tooltip.
  const wrapped = <span style={{ display: "inline-flex", width: "fit-content" }}>{children}</span>;
  if (why == null) return wrapped;
  return (
    <Tooltip title={why} placement="right">
      {wrapped}
    </Tooltip>
  );
}

/** How many units, as the panel says it. */
const unitCount = (count: number) => `${count} ${count === 1 ? "unit" : "units"}`;

/** How many units a Review request carries from a part of what it may cover, as `of` asks. */
export const carried = (part: ReviewPartView, of: ReviewOf) => (of === "what changed" ? part.changed : part.units);

/** Whether a Review request would carry a unit from a part, as `of` asks; a part that carries none is never chosen. */
const carriesAny = (part: ReviewPartView | undefined, of: ReviewOf): part is ReviewPartView => part != null && carried(part, of) > 0;

/**
 * The module or the product level a Review request in a thread covers at
 * first: the one the page shows, `shownScopeId`, while the thread's changes
 * hold something to review there, as `of` asks; else the first that the
 * panel's list of modules shows, in its order, with something to review;
 * else the first it shows.
 */
export function firstCoveredScope(review: ThreadReviewView, of: ReviewOf, shownScopeId: string): string | null {
  const withWork = review.parts.filter((part) => carriesAny(part, of));
  return (withWork.find((part) => part.scopeId === shownScopeId) ?? withWork[0] ?? review.parts[0])?.scopeId ?? null;
}

/**
 * What a Review request in a thread whose changes hold a unit covers, chosen
 * in the panel: one module or the product level among those with a register
 * at the front of the thread's cascade, at first as `firstCoveredScope`
 * chooses, and of it the registers at that front, all chosen at first, each
 * with how many units the request carries from it, as `of` asks; a part
 * that carries none is left out, not chosen, saying why, and a choice left
 * with one option is fixed, saying why.
 */
export function CoverChoice({
  review,
  of,
  chosenScope,
  chosenRegisters,
  onScope,
  onRegisters,
}: {
  review: ThreadReviewView;
  of: ReviewOf;
  chosenScope: string;
  chosenRegisters: readonly string[];
  onScope: (scopeId: string) => void;
  onRegisters: (registers: string[]) => void;
}) {
  const { scopes, scopeStore } = useDelegation();
  const scopeIds = [...new Set(review.parts.map(({ scopeId }) => scopeId))];
  const scopeLabel = (scopeId: string) => scopes.find(({ id }) => id === scopeId)?.name ?? "Product level";
  const store = scopeStore(chosenScope);
  const parts = review.parts.filter(({ scopeId }) => scopeId === chosenScope);
  const stagePart = store == null ? undefined : parts.find(({ register }) => store.workflow.isStage(register));
  const unchanged = (label: string) => `Nothing to review: nothing this thread's changes hold in ${label} changed since it was last reviewed, and no finding or choice is open there.`;
  const slots: { key: string; label: string; part: ReviewPartView | undefined; nothing: string; means?: string }[] = [
    ...(store == null ? [] : store.workflow.registerIds.filter((register) => !store.workflow.isStage(register))).map((register) => {
      const part = parts.find((each) => each.register === register);
      const label = store!.workflow.register(register).label;
      return { key: register, label, part, nothing: part == null ? `Nothing to review: ${label} is not at this thread's cascade front.` : unchanged(label) };
    }),
    {
      key: "stage",
      label: stagePart == null || store == null ? "Current stage" : `Current stage: ${store.workflow.register(stagePart.register).label}`,
      means: "The stage at this thread's cascade front: the earliest where its work can be done now.",
      part: stagePart,
      nothing: stagePart == null || store == null ? "Nothing to review: no stage is at this thread's cascade front." : unchanged(store.workflow.register(stagePart.register).label),
    },
  ];
  const available = slots.filter(({ part }) => carriesAny(part, of));
  return (
    <Stack spacing={0.5}>
      <Why why={scopeIds.length === 1 ? `Only ${scopeLabel(chosenScope)} is at this thread's cascade front.` : null}>
        <TextField select size="small" label="Module" value={chosenScope} disabled={scopeIds.length === 1} onChange={(event) => onScope(event.target.value)} sx={{ width: 328 }}>
          {scopeIds.map((scopeId) => (
            <MenuItem key={scopeId} value={scopeId}>
              {scopeLabel(scopeId)}
            </MenuItem>
          ))}
        </TextField>
      </Why>
      <Typography variant="overline" color="text.secondary" sx={{ lineHeight: 1.5, pt: 0.5 }}>
        What to review
      </Typography>
      {slots.map(({ key, label, part, nothing, means }) => {
        const open = carriesAny(part, of);
        const fixed = open && available.length === 1;
        const why = !open ? nothing : fixed ? `The only part of ${scopeLabel(chosenScope)} with work to review.` : (means ?? null);
        const checked = open && chosenRegisters.includes(part.register);
        return (
          <Why key={key} why={why}>
            <FormControlLabel
              disabled={!open || fixed}
              control={
                <Checkbox
                  size="small"
                  checked={checked}
                  onChange={(event) => {
                    if (!open) return;
                    onRegisters(event.target.checked ? [...chosenRegisters, part.register] : chosenRegisters.filter((register) => register !== part.register));
                  }}
                />
              }
              label={`${label} (${unitCount(part == null ? 0 : carried(part, of))})`}
            />
          </Why>
        );
      })}
    </Stack>
  );
}

/**
 * The panel a Review request is sent from: in a thread whose changes hold a
 * unit, what it covers; the agent it goes to, preselected, one with a finding
 * or a choice open in what the request covers first, with the offered
 * agents first and every other agent and a new agent from each template
 * once the spec owner asks for more; a warning while that agent made
 * changes for the thread or took part in what the request covers; how many
 * units it covers; the main button, focused; and a quiet way to add a
 * message. Given the open Review request of the thread, `assigning`, the
 * same choice of agent, with its warning, gives that request to the agent
 * chosen, with no new message.
 */
export const ReviewPanel = observer(function ReviewPanel({
  scopeId,
  register,
  threadId,
  of,
  label,
  anchor,
  onClose,
  assigning = null,
  chosenFirst = null,
}: {
  scopeId: string;
  register: string;
  threadId: string | null;
  of: ReviewOf;
  label: string;
  anchor: HTMLElement;
  onClose: () => void;
  /** The open Review request of the thread, by its message, to give to an agent; null to send a new one. */
  assigning?: string | null;
  /** In a thread whose changes hold a unit, the module and the register chosen at first, in place of the panel's own first choice; everything stays changeable. */
  chosenFirst?: { scopeId: string; register: string } | null;
}) {
  const delegation = useDelegation();
  const agents = useAgents().view;
  const store = delegation.scopeStore(scopeId);
  const review = threadId == null ? null : (delegation.view.threadReviews[threadKey({ scopeId, threadId })] ?? null);
  const firstScope = review == null ? scopeId : (chosenFirst?.scopeId ?? firstCoveredScope(review, of, delegation.shownScopeId) ?? scopeId);
  const [chosenScope, setChosenScope] = useState(firstScope);
  const partsOf = (chosen: string) => (review?.parts ?? []).filter((part) => part.scopeId === chosen).map((part) => part.register);
  const [chosenRegisters, setChosenRegisters] = useState<string[]>(() => (chosenFirst == null ? partsOf(firstScope) : partsOf(firstScope).filter((each) => each === chosenFirst.register)));
  const held = review?.held === true;
  const covered = review == null ? [] : review.parts.filter((part) => !held || (part.scopeId === chosenScope && chosenRegisters.includes(part.register) && carriesAny(part, of)));
  // Only the agent that gave a finding or a choice can withdraw it, so one with any still open in what the request covers comes first.
  const givers = assigning != null ? [] : covered.flatMap((part) => part.givers);
  const choices = store == null ? null : choicesFor(agents, delegation.view, store, { scopeId, register, threadId }, "review", givers);
  // Giving the request to no agent changes nothing, so the first agent that can take it is chosen at first.
  const first = assigning != null ? choices?.offered.find(({ problem }) => problem == null) : choices?.offered[0];
  const [picked, setPicked] = useState<string | null>(null);
  const chosen = picked ?? (first == null || first.problem != null ? NO_AGENT : `agent:${first.id}`);
  const [more, setMore] = useState(false);
  const [listOpen, setListOpen] = useState(false);
  const askedForMore = useRef(false);
  const [writing, setWriting] = useState(false);
  const [text, setText] = useState("");
  if (choices == null || store == null) return null;
  const hasMore = choices.others.length > 0 || choices.templates.length > 0;
  const target: AssignTarget | null = chosen.startsWith("agent:") ? { agent: chosen.slice("agent:".length) } : chosen.startsWith("template:") ? { template: chosen.slice("template:".length) } : null;
  const count = review == null ? store.registerUnits(register).length : covered.reduce((sum, part) => sum + carried(part, of), 0);
  const ownWork =
    assigning != null && threadId != null
      ? (delegation.view.reviewRequestOwnWork[threadKey({ scopeId, threadId })] ?? [])
      : review == null
        ? (delegation.view.registerOwnWork[`${scopeId}/${register}`] ?? [])
        : [...review.changers, ...covered.flatMap(({ takers }) => takers)];
  const ownWorkOf = target != null && "agent" in target && ownWork.includes(target.agent) ? target.agent : null;
  const send = () => {
    onClose();
    if (assigning != null && threadId != null) {
      if (target != null) attempt(() => delegation.client.assignReviewRequest(scopeId, threadId, assigning, target), "The Review request could not be assigned.");
      return;
    }
    const covers = held ? { scopeId: chosenScope, registers: covered.map((part) => part.register) } : null;
    attempt(() => delegation.client.requestReview({ scopeId, register, threadId, of, covers, text }, target), "The review could not be asked for.");
  };
  return (
    <Popover open anchorEl={anchor} onClose={onClose} anchorOrigin={{ vertical: "bottom", horizontal: "left" }}>
      <Stack spacing={1.5} sx={{ p: 2, width: 360, maxWidth: "100vw" }}>
        {assigning == null && held && review != null && (
          <CoverChoice
            review={review}
            of={of}
            chosenScope={chosenScope}
            chosenRegisters={chosenRegisters}
            onScope={(next) => {
              setChosenScope(next);
              setChosenRegisters(partsOf(next));
            }}
            onRegisters={setChosenRegisters}
          />
        )}
        <TextField
          select
          size="small"
          label="Agent"
          value={chosen}
          onChange={(event) => {
            if (event.target.value !== MORE) setPicked(event.target.value);
          }}
          slotProps={{
            select: {
              open: listOpen,
              onOpen: () => setListOpen(true),
              onClose: () => {
                // Asking for more keeps the list open, now showing every agent.
                if (askedForMore.current) askedForMore.current = false;
                else setListOpen(false);
              },
            },
          }}
        >
          {assigning == null && <MenuItem value={NO_AGENT}>No agent</MenuItem>}
          {choices.offered.map(({ id, label: agentLabel, problem }) => (
            <MenuItem key={id} value={`agent:${id}`} disabled={problem != null}>
              {agentLabel}
            </MenuItem>
          ))}
          {!more && hasMore && (
            <MenuItem
              value={MORE}
              onClick={() => {
                askedForMore.current = true;
                setMore(true);
              }}
            >
              More agents…
            </MenuItem>
          )}
          {more && choices.others.length > 0 && <ListSubheader>Other agents</ListSubheader>}
          {more &&
            choices.others.map(({ id, label: agentLabel, problem }) => (
              <MenuItem key={id} value={`agent:${id}`} disabled={problem != null}>
                {agentLabel}
              </MenuItem>
            ))}
          {more && choices.templates.length > 0 && <ListSubheader>A new agent from a template</ListSubheader>}
          {more &&
            choices.templates.map(({ id, name, problem }) => (
              <MenuItem key={id} value={`template:${id}`} disabled={problem != null}>
                {name}
              </MenuItem>
            ))}
        </TextField>
        {ownWorkOf != null && (
          <Alert severity="warning" variant="outlined">
            {ownWorkText(labelOfId(agents.agents, ownWorkOf), threadId != null)}
          </Alert>
        )}
        {assigning == null && (
          <>
            {writing ? (
              <TextField size="small" multiline minRows={2} maxRows={6} label="Your message" value={text} onChange={(event) => setText(event.target.value)} />
            ) : (
              <Link component="button" variant="caption" underline="hover" sx={{ alignSelf: "flex-start" }} onClick={() => setWriting(true)}>
                Add a message
              </Link>
            )}
            <Typography variant="caption" color="text.secondary">
              {of === "what changed" ? `${unitCount(count)} changed since last reviewed` : `Covers ${unitCount(count)}`}
            </Typography>
          </>
        )}
        <Button variant="contained" autoFocus disabled={assigning != null ? target == null : count === 0} startIcon={<RateReview />} onClick={send}>
          {label}
        </Button>
      </Stack>
    </Popover>
  );
});

/** A button that opens the panel a Review request is sent from. */
export function ReviewRequestButton(props: { scopeId: string; register: string; threadId: string | null; of: ReviewOf; label: string; disabled?: boolean; variant?: "contained" | "outlined" | "text" }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const { disabled = false, variant = "outlined", ...panel } = props;
  return (
    <>
      <Button size="small" variant={variant} disabled={disabled} startIcon={<RateReview />} onClick={(event) => setAnchor(event.currentTarget)}>
        {props.label}
      </Button>
      {anchor != null && <ReviewPanel {...panel} anchor={anchor} onClose={() => setAnchor(null)} />}
    </>
  );
}

/** The button that gives the open Review request of a thread, by its message, to an agent, from the panel a Review request is sent from. */
export function ReviewAssignButton({ scopeId, register, threadId, messageId }: { scopeId: string; register: string; threadId: string; messageId: string }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  return (
    <>
      <Button size="small" onClick={(event) => setAnchor(event.currentTarget)}>
        Assign
      </Button>
      {anchor != null && <ReviewPanel scopeId={scopeId} register={register} threadId={threadId} of="everything" label="Assign" anchor={anchor} assigning={messageId} onClose={() => setAnchor(null)} />}
    </>
  );
}

/**
 * The one button a thread with a Review answer asks for a review with: a
 * menu of a review of what changed, open while `changed` units changed, and
 * of everything, each opening the panel the request is sent from, which
 * says how many units the request carries.
 */
export function ReviewMenuButton({ scopeId, register, threadId, changed }: { scopeId: string; register: string; threadId: string; changed: number }) {
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const [asked, setAsked] = useState<{ of: ReviewOf; anchor: HTMLElement } | null>(null);
  const choose = (of: ReviewOf) => {
    if (menu != null) setAsked({ of, anchor: menu });
    setMenu(null);
  };
  return (
    <>
      <Button size="small" variant="outlined" startIcon={<RateReview />} endIcon={<ArrowDropDown />} onClick={(event) => setMenu(event.currentTarget)}>
        Review
      </Button>
      <Menu anchorEl={menu} open={menu != null} onClose={() => setMenu(null)}>
        <MenuItem disabled={changed === 0} onClick={() => choose("what changed")}>
          What changed
        </MenuItem>
        <MenuItem onClick={() => choose("everything")}>Everything</MenuItem>
      </Menu>
      {asked != null && (
        <ReviewPanel
          scopeId={scopeId}
          register={register}
          threadId={threadId}
          of={asked.of}
          label={asked.of === "what changed" ? "Review what changed" : "Review everything"}
          anchor={asked.anchor}
          onClose={() => setAsked(null)}
        />
      )}
    </>
  );
}
