"use client";

import { Add, AddComment, ArrowBack, Delete, Edit, KeyboardArrowDown, KeyboardArrowUp, MenuBook, Restore, Schedule } from "@mui/icons-material";
import {
  Alert,
  Autocomplete,
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  IconButton,
  LinearProgress,
  ListItemIcon,
  ListItemText,
  MenuItem,
  Paper,
  Stack,
  Tab,
  Tabs,
  TextField,
  Tooltip,
  Typography,
  useMediaQuery,
} from "@mui/material";
import { observer } from "mobx-react-lite";
import { Fragment, type ReactElement, type UIEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { ActionTooltip } from "actions/ActionHint";
import { returnShortcut, signShortcut, registerThreadShortcut, threadShortcut } from "actions/actions";
import { useStoredChoice } from "hooks/storedChoice";
import { giveFocus } from "lib/giveFocus";
import { autoScrollBehavior } from "lib/scroll";

import { type FieldDefinition, itemsFields, nestedFields, ownFieldValues, referenceRuleCondition } from "../definition";
import { type CoverageState, type ImpactState, type ItemState, type OutOfDateCause, type UnitState, type WorkflowModule } from "../module";
import { standingForm } from "../nameForms";
import { revisionOf, textValue, type ItemVersion } from "../records";
import { inListOrder, mentionMarkup, type Thread } from "../threads";
import { NotApprovedReason, SIGNABLE_CATEGORY_LABELS, REGISTER_PROGRESS_LABELS, threadPlace, unitInPlaceOf } from "../units";
import { type MessagePlace, perform, type RemovedUnitMark, type RevealRequest, shownWithRemoved, type ThreadMark, useWorkflowNavigation, useWorkflowView } from "./context";
import CountedLabel from "./CountedLabel";
import { FrameSchedule, FrameScheduleProvider } from "./frameSchedule";
import ItemChip, { ItemOption, useItemLabel } from "./ItemChip";
import ItemEditor, { type EditorTarget } from "./ItemEditor";
import { ItemHistoryDialog } from "./ItemHistory";
import { isFocusKept } from "./keptFocus";
import { landOnCard } from "./landOnCard";
import { SIGNATURE_STATE_PALETTE, registerSignatureState } from "./signatureState";
import { itemEditAllowed, Slot, useCanSign, useWaitsForSpecOwner, useWorkflowSlots } from "./slots";
import ThreadCard, { THREAD_GRID, ThreadMarkNote } from "./ThreadCard";
import { useThreadDock } from "./threadDock";
import ThreadRow from "./ThreadRow";
import ThreadView, { THREAD_BUTTON, threadsAt } from "./ThreadView";
import UnitFrame from "./UnitFrame";
import VersionDiff from "./VersionDiff";
import WrittenText from "./WrittenText";

interface CardControls {
  openThread: (unitId: string, anchor: HTMLElement) => void;
  edit: (itemId: string) => void;
  sign: (unitId: string) => void;
  editable: boolean;
  /** Whether an item can be edited now: by the stage rule, or as the thread rules say of an item a thread's own work holds, and as another module's lock lets it. */
  editsItem: (itemId: string) => boolean;
  /** Whether a thread can be opened on a unit now. */
  opensThreads: boolean;
}

/** The colours that tell the options of a cued choice field apart, by the option's position. */
const CUE_COLORS = ["info", "secondary", "warning", "success", "error", "primary"] as const;

/** Each choice field's value of an item's version, such as its priority, a one-of's chosen alternative among them, as chips; an option of a cued field in a colour of its own. */
function ChoiceChips({ kind, version }: { kind: string; version: ItemVersion }) {
  const { workflow } = useWorkflowView();
  const choices = ownFieldValues(workflow.kind(kind).fields, version.content).flatMap(({ field, value }) => (field.type === "choice" && textValue(value) !== "" ? [{ field, value: textValue(value) }] : []));
  return choices.map(({ field, value }) => {
    const position = field.options.indexOf(value);
    const cue = field.cued && position >= 0 ? CUE_COLORS[position % CUE_COLORS.length] : undefined;
    return <Chip key={field.name} size="small" label={value} color={cue} variant={cue == null ? "filled" : "outlined"} sx={{ alignSelf: "flex-start" }} />;
  });
}

/** An item's version as it reads, with each choice field's value under it unless the card shows them in its header. */
function Fields({ kind, version, choices = true }: { kind: string; version: ItemVersion; choices?: boolean }) {
  const { module, workflow } = useWorkflowView();
  const marks = module.marksOf(kind, version.content);
  const prefix = workflow.prefixOf(kind);
  return (
    <Stack spacing={0.5}>
      <WrittenText text={module.displayOf(kind, version.content)} variant="body1" lead={prefix ?? undefined} />
      {choices && <ChoiceChips kind={kind} version={version} />}
      {marks.map((mark) => (
        <Chip key={mark} size="small" color="warning" variant="outlined" label={mark} sx={{ alignSelf: "flex-start" }} />
      ))}
    </Stack>
  );
}

/**
 * Every item a version of an item links to, each as a chip: those its
 * items fields choose, under each field's label, then those it lists and
 * those it counts as linking to without listing them. With `causes`, each
 * chip of an item that makes it out of date says why.
 */
function Links({ kind, itemId, version, causes = [] }: { kind: string | null; itemId: string | null; version: ItemVersion; causes?: readonly OutOfDateCause[] }) {
  const { module } = useWorkflowView();
  const chosen = kind == null ? [] : module.chosenOf(kind, version.content);
  const shown = new Set(chosen.flatMap(({ items }) => items.map(({ id }) => id)));
  const links = kind == null
    ? { references: version.references, countedReferences: [], dependencies: version.dependencies, countedDependencies: [] }
    : module.linksOfVersion(kind, version, itemId);
  const groups: { label: string; items: { id: string; detail?: string }[] }[] = [
    ...chosen.map(({ label, items }) => ({ label, items: items.map(({ id, name }) => ({ id, detail: name })) })),
    { label: "References", items: links.references.map((id) => ({ id })) },
    { label: "Counts as referencing", items: links.countedReferences.filter((id) => !shown.has(id)).map((id) => ({ id })) },
    { label: "Depends on", items: links.dependencies.map((id) => ({ id })) },
    { label: "Counts as depending on", items: links.countedDependencies.filter((id) => !shown.has(id)).map((id) => ({ id })) },
  ].filter(({ items }) => items.length > 0);
  if (groups.length === 0) return null;
  return (
    <Stack direction="row" sx={{ gap: 0.5, flexWrap: "wrap", mt: 1, alignItems: "center" }}>
      {groups.map(({ label, items }, index) => (
        <Fragment key={label}>
          <Typography variant="caption" color="text.secondary" sx={{ ml: index === 0 ? 0 : 1 }}>{label}</Typography>
          {items.map((item) => {
            const cause = causes.find(({ id }) => id === item.id);
            return <ItemChip key={item.id} itemId={item.id} detail={item.detail} reasons={cause?.reasons} change={cause?.change} />;
          })}
        </Fragment>
      ))}
    </Stack>
  );
}

/** Each item that makes an out-of-date item out of date, and why, one per line. */
function CauseLines({ causes }: { causes: readonly OutOfDateCause[] }) {
  const label = useItemLabel();
  return (
    <Stack spacing={0.25}>
      {causes.map((cause) => (
        <Typography key={cause.id} variant="caption">{label(cause.id, { reasons: cause.reasons })}</Typography>
      ))}
    </Stack>
  );
}

const ItemCard = observer(function ItemCard({ state, controls }: { state: ItemState; controls: CardControls }) {
  const { module, workflow, preview } = useWorkflowView();
  const signable = useCanSign()(state.unitId);
  const mark = preview?.of(state.unitId) ?? null;
  const definition = workflow.kind(state.itemKind);
  const named = module.namedItem(state.itemId);
  // What the item causes for other units shows only outside a preview, which shows what an earlier state holds.
  const dependents = preview == null ? module.dependentsOutOfDate(state.itemId) : [];
  const unreferenced = preview == null ? module.stagesNotReferencing(state.itemId) : [];
  const signed = state.signature?.version ?? null;
  const changedSinceSigned = signed != null && revisionOf(signed) !== state.revision;
  const [historyOpen, setHistoryOpen] = useState(false);
  const edits = controls.editsItem(state.itemId);
  // Kept out of the menu, which closes and unmounts what it holds.
  const historyDialog = preview == null && (
    <ItemHistoryDialog
      open={historyOpen}
      onClose={() => setHistoryOpen(false)}
      itemId={state.itemId}
      kind={state.itemKind}
      revision={`${state.revision} ${state.signature?.at ?? ""}`}
      renderVersion={(version) => <Fields kind={state.itemKind} version={version} />}
    />
  );
  return (
    <UnitFrame
      times={{ addedAt: module.locate(state.itemId)?.item.addedAt ?? null, signature: state.signature, counts: state.signatureCounts }}
      // The history is read from the project now, so a preview of an earlier state offers none.
      onOpenHistory={preview == null ? () => setHistoryOpen(true) : undefined}
      unitId={state.unitId}
      title={
        <Stack direction="row" sx={{ alignItems: "baseline", gap: 1 }}>
          <Typography variant="subtitle1" sx={{ fontWeight: 700 }}>{named == null ? state.code : named.shownName}</Typography>
          <Typography variant="caption" color="text.secondary">{definition.label}</Typography>
        </Stack>
      }
      labels={<ChoiceChips kind={state.itemKind} version={state.version} />}
      approved={state.approved}
      reasons={state.reasons}
      reasonNotes={state.outOfDateCauses.length === 0 ? {} : { [NotApprovedReason.OutOfDate]: <CauseLines causes={state.outOfDateCauses} /> }}
      signLabel={state.removed ? "Sign removal" : state.outOfDate && state.signatureCounts ? "Sign as it is" : "Sign"}
      opensThreads={controls.opensThreads}
      onOpenThread={(anchor) => controls.openThread(state.unitId, anchor)}
      onSign={() => controls.sign(state.unitId)}
      menu={(close) => [
        edits && !state.removed && (
          <MenuItem key="edit" onClick={() => { close(); controls.edit(state.itemId); }}>
            <ListItemIcon><Edit fontSize="small" /></ListItemIcon>
            <ListItemText>Edit</ListItemText>
          </MenuItem>
        ),
        edits && !state.removed && (
          <MenuItem key="remove" onClick={() => { close(); void perform(() => module.writeItems([{ type: "remove", item: state.itemId }]), "The item could not be removed."); }}>
            <ListItemIcon><Delete fontSize="small" /></ListItemIcon>
            <ListItemText>Remove</ListItemText>
          </MenuItem>
        ),
        edits && changedSinceSigned && (
          <MenuItem key="restore" onClick={() => { close(); void perform(() => module.restoreSigned(state.itemId), "The signed version could not be restored."); }}>
            <ListItemIcon><Restore fontSize="small" /></ListItemIcon>
            <ListItemText>Return to the signed version</ListItemText>
          </MenuItem>
        ),
        // The history is read from the project now, so a preview of an earlier state offers none.
        preview == null && (
          <MenuItem key="history" onClick={() => { close(); setHistoryOpen(true); }}>
            <ListItemIcon><Schedule fontSize="small" /></ListItemIcon>
            <ListItemText>History</ListItemText>
          </MenuItem>
        ),
      ]}
    >
      {state.removed && (
        <Alert
          severity={signable ? "warning" : "info"}
          icon={signable ? undefined : false}
          sx={signable ? { mb: 1 } : { mb: 1, bgcolor: "action.hover", color: "text.secondary" }}
        >
          Removed: signing its removal takes it out of the register.
        </Alert>
      )}
      <Fields kind={state.itemKind} version={state.version} choices={false} />
      {mark?.change === "change" && mark.versionNow != null && (
        <Box sx={{ my: 1 }}>
          <VersionDiff kind={state.itemKind} signed={mark.versionNow} current={state.version} caption="From the project now to this state" />
        </Box>
      )}
      <Links kind={state.itemKind} itemId={state.itemId} version={state.version} causes={state.outOfDateCauses} />
      {dependents.length > 0 && (
        <Stack direction="row" sx={{ gap: 0.5, flexWrap: "wrap", mt: 1, alignItems: "center" }}>
          <Typography variant="body2" color="warning.main">Makes out of date</Typography>
          {dependents.map(({ id }) => <ItemChip key={id} itemId={id} />)}
        </Stack>
      )}
      {unreferenced.length > 0 && (
        <Typography variant="body2" color="warning.main" sx={{ mt: 1 }}>
          No item of {unreferenced.map((register) => workflow.register(register).label).join(" or ")} references it.
        </Typography>
      )}
      {changedSinceSigned && (
        <Box sx={{ mt: 1 }}>
          <VersionDiff kind={state.itemKind} signed={signed} current={state.version} />
        </Box>
      )}
      {historyDialog}
    </UnitFrame>
  );
});

/** A unit bringing a previewed state back would remove: the state lacks it, so it shows as the project holds it now. */
function RemovedCard({ mark }: { mark: RemovedUnitMark }) {
  return (
    <Paper
      variant="outlined"
      tabIndex={0}
      data-unit-card={mark.unitId}
      sx={{
        p: 1.5,
        borderStyle: "dashed",
        borderLeft: 4,
        borderLeftColor: "error.main",
        opacity: 0.8,
        outline: "none",
        "&:focus-visible, &:focus-within": { boxShadow: (theme) => `0 0 0 2px ${theme.vars.palette.primary.main}` },
      }}
    >
      <Stack direction="row" sx={{ alignItems: "center", gap: 1, flexWrap: "wrap" }}>
        <Typography variant="subtitle1" sx={{ fontWeight: 700, flexGrow: 1, "&::first-letter": { textTransform: "uppercase" } }}>{mark.label}</Typography>
        <Chip size="small" color="error" variant="outlined" label="Would be removed" />
      </Stack>
      <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>{mark.textNow}</Typography>
    </Paper>
  );
}

const CoverageCard = observer(function CoverageCard({ state, controls }: { state: CoverageState; controls: CardControls }) {
  const { module, workflow } = useWorkflowView();
  const covered = module.versionOf(state.itemId);
  const kind = module.locate(state.itemId)?.item.kind;
  return (
    <UnitFrame
      times={{ addedAt: null, signature: state.signature, counts: state.signatureCounts }}
      unitId={state.unitId}
      title={
        <Stack direction="row" sx={{ alignItems: "center", gap: 1 }}>
          <Typography variant="subtitle1" sx={{ fontWeight: 700 }}>Coverage of</Typography>
          <ItemChip itemId={state.itemId} />
        </Stack>
      }
      approved={state.approved}
      reasons={state.reasons}
      signLabel="Sign: fully covered"
      opensThreads={controls.opensThreads}
      onOpenThread={(anchor) => controls.openThread(state.unitId, anchor)}
      onSign={() => controls.sign(state.unitId)}
    >
      {covered != null && kind != null && <Fields kind={kind} version={covered} />}
      <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
        Signing confirms that these items of {workflow.register(state.register).label} referencing it cover it fully:
      </Typography>
      {state.referencing.length === 0 ? (
        <Typography variant="body2" color="warning.main" sx={{ mt: 0.5 }}>No item references it.</Typography>
      ) : (
        <Stack direction="row" sx={{ mt: 0.5, gap: 0.5, flexWrap: "wrap" }}>
          {state.referencing.map((id) => <ItemChip key={id} itemId={id} />)}
        </Stack>
      )}
    </UnitFrame>
  );
});

const ImpactCard = observer(function ImpactCard({ state, controls }: { state: ImpactState; controls: CardControls }) {
  const { module, workflow } = useWorkflowView();
  const kind = module.findLinked(state.itemId)?.kind ?? null;
  const [asking, setAsking] = useState(false);
  const [target, setTarget] = useState<string | null>(null);
  const label = module.unitShownLabel(state.unitId).replace(/^impact of /, "");
  const named = module.namedItem(state.itemId);
  const change = state.after.removed ? "removal" : "change";
  const candidates = module.activeItems(state.register);
  const ask = async () => {
    if (target == null || !controls.editable) return;
    const changed = named == null ? label : mentionMarkup(named.name, named.id, standingForm(named));
    const sent = await perform(
      () => module.messageUnit(target, `Reference ${changed}: this item relies on its ${change} without referencing it.`),
      "The message could not be sent.",
    );
    if (sent) {
      setAsking(false);
      setTarget(null);
    }
  };
  return (
    <UnitFrame
      times={{ addedAt: null, signature: state.signature, counts: state.signatureCounts }}
      unitId={state.unitId}
      title={
        <Stack direction="row" sx={{ alignItems: "center", gap: 1 }}>
          <Typography variant="subtitle1" sx={{ fontWeight: 700 }}>Impact of {state.after.removed ? "the removal of" : "the change to"}{kind == null ? ` ${label}` : ""}</Typography>
          {kind != null && <ItemChip itemId={state.itemId} />}
        </Stack>
      }
      approved={state.approved}
      reasons={state.reasons}
      signLabel="Sign: nothing relies on it unreferenced"
      opensThreads={controls.opensThreads}
      onOpenThread={(anchor) => controls.openThread(state.unitId, anchor)}
      onSign={() => controls.sign(state.unitId)}
      actions={
        controls.editable && (
          <Button size="small" onClick={() => setAsking(!asking)}>
            Ask for the missing reference
          </Button>
        )
      }
    >
      <Typography variant="body2" color="text.secondary">
        Signing confirms that no approved item of {workflow.register(state.register).label} relies on this {change} without referencing {label}.
      </Typography>
      <Stack direction={{ xs: "column", md: "row" }} sx={{ gap: 2, mt: 1 }}>
        <Box sx={{ flex: 1 }}>
          <Typography variant="caption" color="text.secondary">As it was</Typography>
          {kind == null ? (
            <Typography variant="body1">{label}</Typography>
          ) : (
            <Fields kind={kind} version={state.before} />
          )}
          <Links kind={kind} itemId={state.itemId} version={state.before} />
        </Box>
        <Box sx={{ flex: 1 }}>
          <Typography variant="caption" color="text.secondary">{state.after.removed ? "Removed, as it was before its removal" : "As it is now"}</Typography>
          {kind != null && (
            <>
              <Fields kind={kind} version={state.after} />
              <Links kind={kind} itemId={state.itemId} version={state.after} />
            </>
          )}
        </Box>
      </Stack>
      {kind != null && <Box sx={{ mt: 1 }}><VersionDiff kind={kind} signed={state.before} current={state.after} /></Box>}
      {asking && controls.editable && (
        <Stack direction="row" sx={{ gap: 1, mt: 1, alignItems: "center" }}>
          <Autocomplete
            size="small"
            sx={{ minWidth: 320 }}
            options={candidates.map(({ id }) => id)}
            getOptionLabel={(id) => `${module.shownNameOf(id) ?? id} ${module.readableText(module.textOf(id))}`}
            renderValue={(id) => <ItemChip itemId={id} opens={false} />}
            renderOption={({ key, ...props }, id) => <li key={key} {...props}><ItemOption itemId={id} /></li>}
            value={target}
            onChange={(_event, value) => setTarget(value)}
            renderInput={(params) => <TextField {...params} label="Item missing the reference" />}
          />
          <Button size="small" variant="contained" disabled={target == null} onClick={() => void ask()}>
            Send
          </Button>
        </Stack>
      )}
    </UnitFrame>
  );
});

/** A kind's fields as its rules list them; the alternatives of a one-of, of which it holds one, read as such. */
function RuleFields({ fields, depth = 0, alternatives = false }: { fields: readonly FieldDefinition[]; depth?: number; alternatives?: boolean }) {
  return (
    <Stack spacing={0.5} sx={{ pl: depth === 0 ? 2 : 1 }}>
      {fields.map((field) => (
        <Box key={field.name}>
          <Typography variant="body2">
            <Box component="span" sx={{ fontWeight: 600 }}>{field.label}</Box> ({alternatives ? "alternative" : field.required ? "required" : "optional"}): {field.description}
          </Typography>
          {nestedFields(field).length > 0 && <RuleFields fields={nestedFields(field)} depth={depth + 1} alternatives={field.type === "one of"} />}
        </Box>
      ))}
    </Stack>
  );
}

function RuleList({ rules }: { rules: readonly string[] }) {
  return (
    <Box component="ul" sx={{ pl: 3, my: 0 }}>
      {rules.map((rule, index) => (
        <Typography key={index} component="li" variant="body2" sx={{ mb: 1 }}>
          {rule}
        </Typography>
      ))}
    </Box>
  );
}

/** One item of an example, as it is shown. */
function ExampleText({ text }: { text: string }) {
  return (
    <Box sx={{ pl: 2, py: 0.5, borderLeft: 2, borderColor: "divider" }}>
      <WrittenText text={text} />
    </Box>
  );
}

/** A name with "a" or "an" in front. */
function withArticle(name: string): string {
  return `${/^[aeiou]/i.test(name) ? "an" : "a"} ${name}`;
}

/** Names as a sentence lists them, such as "user stories, quality goals or constraints". */
function wordList(names: readonly string[], joiner: "and" | "or"): string {
  return names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} ${joiner} ${names.at(-1)}`;
}

/**
 * The published rules of a register's kinds, opened at one, each other kind a
 * tab away: its question first, then its register's place, its fields and
 * links, its rules, the shared rules and its examples.
 */
function RulesDialog({ register, initialKind, onClose }: { register: string; initialKind: string; onClose: () => void }) {
  const { workflow } = useWorkflowView();
  const registerDefinition = workflow.register(register);
  const [kind, setKind] = useState(initialKind);
  const definition = workflow.kind(kind);
  const stageKind = workflow.stageKind(kind);
  const published = workflow.publishedRules(kind);
  const bases = workflow.asStage(register)?.buildsOn ?? [];
  const label = (name: string) => workflow.kind(name).label.toLowerCase();
  const plural = (name: string) => workflow.kind(name).plural.toLowerCase();
  const links = new Set([
    ...(stageKind?.covers == null ? [] : [`Its items give the coverage of the ${wordList(stageKind.covers.map(plural), "and")}.`]),
    ...(stageKind?.mustReference ?? []).map((rule) => {
      const condition = referenceRuleCondition(rule, definition.fields);
      return `Each ${condition == null ? "" : `whose ${condition} `}references at least one ${wordList(rule.kinds.map(label), "or")}.`;
    }),
    ...itemsFields(definition.fields).map(
      (field) => `Each counts as ${bases.includes(workflow.registerOfKind(field.of)) ? "referencing" : "depending on"} the ${plural(field.of)} its ${field.label} field chooses, without listing them.`,
    ),
    ...(stageKind?.mayNotReference ?? []).map((name) => `Each references no ${label(name)}.`),
    ...(stageKind?.referencesSingle ?? []).map((name) => `Each counts as referencing the ${label(name)}, without listing it.`),
    ...(definition.dependsOnSingle ?? []).map((name) => `Each counts as depending on the ${label(name)}, without listing it.`),
  ]);
  return (
    <Dialog open onClose={onClose} maxWidth="md" fullWidth>
      <DialogTitle>{definition.plural}: published rules</DialogTitle>
      {registerDefinition.kinds.length > 1 && (
        <Tabs value={kind} onChange={(_event, chosen: string) => setKind(chosen)} variant="scrollable" scrollButtons="auto" aria-label="Kinds of item" sx={{ px: 2, borderBottom: 1, borderColor: "divider" }}>
          {registerDefinition.kinds.map((each) => (
            <Tab key={each.kind} value={each.kind} label={each.plural} sx={{ textTransform: "none" }} />
          ))}
        </Tabs>
      )}
      <DialogContent>
        <Typography variant="subtitle1">The question {definition.single ? "it answers" : "each answers"}</Typography>
        <Typography variant="body1" sx={{ fontWeight: 600, mb: 2 }}>{published.question}</Typography>
        <Typography variant="body2" sx={{ mb: 1 }}>
          {bases.length === 0
            ? `${registerDefinition.label} builds on no stage.`
            : `${registerDefinition.label} builds on ${wordList(bases.map((stage) => workflow.register(stage).label), "and")}.`}
          {` Code ${definition.code}${definition.single ? ", one item only" : ""}.`}
        </Typography>
        {[...links].map((line) => (
          <Typography key={line} variant="body2" sx={{ mb: 1 }}>{line}</Typography>
        ))}
        <Typography variant="subtitle1" sx={{ mt: 2 }}>Fields</Typography>
        <RuleFields fields={definition.fields} />
        {published.rules.length > 0 && (
          <>
            <Typography variant="subtitle1" sx={{ mt: 2 }}>Rules</Typography>
            <RuleList rules={published.rules} />
          </>
        )}
        <Typography variant="subtitle1" sx={{ mt: 2 }}>Rules of every kind</Typography>
        <RuleList rules={published.shared} />
        <Typography variant="subtitle1" sx={{ mt: 2 }}>Examples</Typography>
        <Stack spacing={1.5}>
          <Box>
            <Typography variant="subtitle2" color="success.main" sx={{ "&::first-letter": { textTransform: "uppercase" } }}>{withArticle(label(kind))}</Typography>
            <ExampleText text={published.examples.good.text} />
            {published.examples.good.details != null && (
              <Typography variant="caption" color="text.secondary" sx={{ pl: 2 }}>{published.examples.good.details}</Typography>
            )}
          </Box>
          {published.examples.traps.map((trap, index) => (
            <Box key={index}>
              <Typography variant="subtitle2" color="error.main" sx={{ "&::first-letter": { textTransform: "uppercase" } }}>
                {trap.kind === kind ? `a wrong ${label(kind)}` : `${withArticle(label(trap.kind))} that could pass for ${withArticle(label(kind))}`}
              </Typography>
              <ExampleText text={trap.text} />
              <Typography variant="body2" color="text.secondary" sx={{ pl: 2, mt: 0.5 }}>{trap.why}</Typography>
            </Box>
          ))}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Close</Button>
      </DialogActions>
    </Dialog>
  );
}

/** The cards of a tab's units, with the units a preview would remove placed after the units they follow. */
function cardsOf<State extends UnitState>(units: readonly State[], removed: readonly RemovedUnitMark[], card: (state: State) => React.ReactNode): React.ReactNode[] {
  const byId = new Map(units.map((state) => [state.unitId, state]));
  const marks = new Map(removed.map((mark) => [mark.unitId, mark]));
  return shownWithRemoved(units.map(({ unitId }) => unitId), removed).map((unitId) => {
    const state = byId.get(unitId);
    return state == null ? <RemovedCard key={unitId} mark={marks.get(unitId)!} /> : card(state);
  });
}

function isEditable(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
}

/** Whether what has the focus keeps it as a place asked for shows: the request says so, and it is still there, or its overlay is about to take the focus. */
function staysPut({ keepsFocus }: Pick<RevealRequest, "keepsFocus">): boolean {
  return keepsFocus === true && (document.activeElement !== document.body || isFocusKept());
}

/**
 * The keys of the tabs holding what belongs to the whole register rather than
 * to one kind: its coverages, its impacts, and its threads on the register
 * itself and on units that are gone. Their prefix keeps them apart from the
 * kinds' own names.
 */
const COVERAGES_TAB = "whole-register:coverages";
const IMPACTS_TAB = "whole-register:impacts";
const RESOLVED_TAB = "whole-register:resolved";

/** The tab that shows a unit: its own kind for an item, and the register's coverages or impacts for those. */
function tabOf(unit: { kind: UnitState["kind"]; itemKind?: string | null }): string {
  switch (unit.kind) {
    case "item":
      return unit.itemKind!;
    case "coverage":
      return COVERAGES_TAB;
    case "impact":
      return IMPACTS_TAB;
  }
}

/**
 * One register: its name with the way to its published rules, its state,
 * progress and what in it is signable, a row for each open thread on it or
 * on its units, then its tab bar. The kinds' tabs come first; to their
 * right, apart from them, a tab holds the register's coverages and one its
 * impacts, each where the register can hold any, and last one its resolved
 * threads. Every tab shows at all times, saying when it holds nothing. A
 * kind's tab shows that kind's items and its add button; a whole-register tab
 * shows what no one kind holds. j and k move between the units shown,
 * Shift+J and Shift+K between the signable ones, whatever tab they are in,
 * g and Shift+G to the first and last, s signs the focused one and goes to
 * the next signable one, and c opens its threads, where a message is
 * written. An open thread shows beside its card or row, docked at the
 * right, where it follows the focused card, or full screen on a narrow
 * screen.
 */
const RegisterView = observer(function RegisterView({ register }: { register: string }) {
  const { module, workflow, preview } = useWorkflowView();
  const definition = workflow.register(register);
  const summary = module.registerSummary(register);
  const slots = useWorkflowSlots();
  const dock = useThreadDock();
  const canSign = useCanSign();
  /** Whether the page can change the project: it shows no earlier state of it in a preview, and no other module locks it. */
  const changeable = preview == null && slots.lock == null;
  /** Whether the register's work can be changed: it is not a closed stage, and the page can change the project. */
  const editable = summary.open !== false && changeable;
  /** Whether a thread can be opened in the register: it is not closed to new threads, and the page can change the project. */
  const opensThreads = changeable && module.threadClosed(null, register, "new threads") == null;
  const stage = workflow.asStage(register);
  /** The stages a closed stage waits for to be complete. */
  const waitingFor = module.waitingFor(register);
  /** The units a preview would remove, which its state lacks, each with the tab it shows in. */
  const removedMarks = (preview?.removed(register) ?? []).map((mark) => ({ mark, tab: tabOf({ kind: mark.unitKind, itemKind: mark.itemKind }) }));
  const firstKind = definition.kinds[0]!.kind;
  const [shownTab, setShownTab] = useState(firstKind);
  const alone = slots.shownAlone?.units ?? null;
  const allUnits = module.registerUnits(register).filter((unit) => alone == null || alone.has(unit.unitId));
  const coverages = allUnits.filter((unit): unit is CoverageState => unit.kind === "coverage");
  const impacts = allUnits.filter((unit): unit is ImpactState => unit.kind === "impact");
  const waitsForSpecOwner = useWaitsForSpecOwner();
  const registerThreads = module.threadsOfRegister(register);
  /** The register's threads in the order threads are listed: each open one a row of the header, at a place of its own, and each resolved one a card of the Resolved tab. */
  const listedThreads = inListOrder(registerThreads, (listed) => listed);
  const openPlaces = listedThreads.flatMap((listed) => (listed.resolution == null ? [threadPlace(listed)] : []));
  const resolvedThreads = listedThreads.filter((listed) => listed.resolution != null);
  const threadsWaiting = registerThreads.filter(waitsForSpecOwner).length;
  /** The threads on units neither state holds that a preview would change, and of those the ones its state lacks. */
  const threadMarks = preview?.threads(register) ?? [];
  const threadsOnlyNow = threadMarks.filter(({ onlyNow }) => onlyNow);
  const kindTabs = definition.kinds.map(({ kind }) => kind);
  const marksIn = (tab: string) => removedMarks.filter((entry) => entry.tab === tab).map(({ mark }) => mark);
  /**
   * The tabs of what belongs to the whole register, after the kinds' tabs:
   * for a stage, coverages where its kinds cover any kind and impacts where
   * it builds on a stage; and resolved threads.
   */
  const wholeTabs = [
    ...(stage != null && stage.kinds.some(({ covers }) => (covers ?? []).length > 0) ? [COVERAGES_TAB] : []),
    ...(stage != null && stage.buildsOn.length > 0 ? [IMPACTS_TAB] : []),
    RESOLVED_TAB,
  ];
  const activeTab = shownTab;
  const kindShown = kindTabs.includes(activeTab);
  const units = allUnits.filter((unit) => tabOf(unit) === activeTab);
  /** Every unit the register shows, in the order its tabs show them: each kind's items, then its coverages and impacts; only those shown alone, if any are. */
  const orderedUnits = (): UnitState[] => module.unitsInShownOrder(register).filter((unit) => alone == null || alone.has(unit.unitId));
  /** Where the threads open are, as `threadPlace` names it, or null for the box that opens a thread on the register; where the overlay shows; and whether its box takes the focus. */
  const [thread, setThread] = useState<{ place: string | null; anchor: HTMLElement | null; autoFocus: boolean; message?: MessagePlace } | null>(null);
  /** Whether threads open docked, remembered in this browser until the dock is closed. */
  const [chosenForm, setChosenForm] = useStoredChoice("requireganizer.threadForm", ["overlay", "docked"]);
  const narrow = useMediaQuery((theme) => theme.breakpoints.down("md"));
  const threadForm = narrow ? "full" : chosenForm;
  /** The item being written in the side panel, and the target asked for while it has unsaved changes. */
  const [editor, setEditor] = useState<EditorTarget | null>(null);
  const [pendingEditor, setPendingEditor] = useState<{ next: EditorTarget | null } | null>(null);
  const editorDirty = useRef(false);
  const onEditorDirtyChange = useCallback((dirty: boolean) => {
    editorDirty.current = dirty;
  }, []);
  /** Opens, switches or closes the side panel, asking first when that would discard unsaved changes. */
  const requestEditor = (next: EditorTarget | null) => {
    if (editor != null && editorDirty.current) {
      setPendingEditor({ next });
      return;
    }
    editorDirty.current = false;
    setPendingEditor(null);
    setEditor(next);
  };
  const [rulesOpen, setRulesOpen] = useState(false);
  const [compact, setCompact] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const { opener, returnToOpener, revealRequest, revealed } = useWorkflowNavigation();
  /** The unit a switch of tab is made to show, around which the tab's first frames are. */
  const tabTarget = useRef<string | null>(null);
  /**
   * Each tab shown has its schedule: its first frames, around the unit to
   * reveal, show their content at once, the others once they come near or
   * the page is idle.
   */
  const scheduleFor = (tab: string) =>
    new FrameSchedule(
      orderedUnits().filter((unit) => tabOf(unit) === tab).map(({ unitId }) => unitId),
      tabTarget.current ?? revealRequest?.unitId ?? null,
    );
  const [schedule, setSchedule] = useState(() => ({ tab: activeTab, frames: scheduleFor(activeTab) }));
  if (schedule.tab !== activeTab) setSchedule({ tab: activeTab, frames: scheduleFor(activeTab) });
  const { frames } = schedule;
  useLayoutEffect(() => {
    tabTarget.current = null;
    frames.start(containerRef.current!);
    return () => frames.stop();
  }, [frames]);

  /** The way to stop the landing on the card revealed last, while it is on its way or keeps that card in place. */
  const landing = useRef<(() => void) | null>(null);
  useEffect(() => () => landing.current?.(), [frames]);

  /**
   * Focus a unit's card and scroll it into view inside the items' area, with a margin on either side.
   * With `actionsAt`, the card's actions are put at that height instead, so they land where the
   * pointer already is, unless that would put the top of the card above the area. The card stays
   * there while the cards around it show their content, until the person scrolls or acts.
   * With `keepsFocus`, it only scrolls into view.
   */
  const reveal = (card: HTMLElement | undefined, { actionsAt, keepsFocus = false }: { actionsAt?: number; keepsFocus?: boolean } = {}) => {
    const container = containerRef.current;
    if (card == null || container == null) return;
    if (!keepsFocus) giveFocus(card, { preventScroll: true });
    landing.current?.();
    landing.current = null;
    /** How far the items' area is to scroll for the card to be where it should be. */
    const wanted = () => {
      const margin = 16;
      const top = container.getBoundingClientRect().top + margin;
      const bottom = container.getBoundingClientRect().bottom - margin;
      const { top: cardTop, bottom: cardBottom } = card.getBoundingClientRect();
      const actions = card.querySelector("[data-unit-actions]");
      if (actionsAt != null && actions != null) return Math.min(actions.getBoundingClientRect().top - actionsAt, cardTop - top);
      if (cardTop < top) return cardTop - top;
      if (cardBottom > bottom) return Math.min(cardBottom - bottom, cardTop - top);
      return 0;
    };
    const land = () => {
      landing.current?.();
      landing.current = card.isConnected ? landOnCard(container, card, wanted, autoScrollBehavior() === "smooth") : null;
    };
    // A card that is still a placeholder shows its content now, and the move starts once it has its height.
    if (frames.show(card)) {
      const waiting = requestAnimationFrame(land);
      landing.current = () => cancelAnimationFrame(waiting);
    } else land();
  };

  /** Where a unit's actions are on screen now, if its card is shown. */
  const actionsTopOf = (unitId: string): number | undefined =>
    cards()
      .find((card) => card.dataset.unitCard === unitId)
      ?.querySelector("[data-unit-actions]")
      ?.getBoundingClientRect().top;

  // The gap between the two thresholds keeps the header from flickering at the boundary.
  const onScroll = (event: UIEvent<HTMLDivElement>) => {
    const scrolled = event.currentTarget.scrollTop;
    if (!compact && scrolled > 64) setCompact(true);
    else if (compact && scrolled < 8) setCompact(false);
  };

  const cards = useCallback(
    () => Array.from(containerRef.current?.querySelectorAll<HTMLElement>("[data-unit-card]") ?? []),
    [],
  );

  const focusedUnit = (): string | null => {
    const active = document.activeElement instanceof HTMLElement ? document.activeElement.closest<HTMLElement>("[data-unit-card]") : null;
    return active?.dataset.unitCard ?? null;
  };

  /** Show a unit's card, switching to its tab first when it shows in another one. */
  const showUnit = (unitId: string, actionsAt?: number) => {
    const state = module.unitState(unitId);
    const tab = state == null ? null : tabOf(state);
    if (tab != null && tab !== activeTab) {
      tabTarget.current = unitId;
      setShownTab(tab);
      // The card exists once the tab's content has drawn.
      requestAnimationFrame(() => reveal(cards().find((card) => card.dataset.unitCard === unitId), { actionsAt }));
      return;
    }
    reveal(cards().find((card) => card.dataset.unitCard === unitId), { actionsAt });
  };

  const { focused, withFocusMove } = useWorkflowNavigation();

  /** Sign a signable unit, then move to the next that is signable. */
  const sign = async (unitId: string) => {
    if (!canSign(unitId)) return;
    const actionsAt = actionsTopOf(unitId);
    // The order the person saw, across the register's tabs: a signature can move its own unit, such as a removed item to the end of its kind's tab.
    // The move goes with the signature: the project works out once where it moves the focus, the step records that for redo, and the page goes there.
    const focusMove = { from: unitId, shownBefore: orderedUnits().map(({ unitId: id }) => id) };
    let next: string | null = null;
    const signed = await perform(async () => {
      next = await withFocusMove(focusMove, () => module.sign(unitId, module.signingCovers(unitId) ?? ""));
    }, "The signature could not be given.");
    if (!signed) return;
    // Find and measure the next card once the page has redrawn after the signature, so it is a card still on the page.
    requestAnimationFrame(() => {
      if (next != null) showUnit(next, actionsAt);
    });
  };

  const move = (direction: 1 | -1) => {
    const all = cards();
    if (all.length === 0) return;
    const index = all.findIndex((card) => card.dataset.unitCard === focusedUnit());
    const next = all[index === -1 ? (direction === 1 ? 0 : all.length - 1) : Math.min(all.length - 1, Math.max(0, index + direction))];
    reveal(next);
  };

  /** Move to the next or previous signable unit, across the register's tabs and wrapping around. */
  const moveToSignable = (direction: 1 | -1) => {
    const all = orderedUnits();
    const index = all.findIndex(({ unitId }) => unitId === focusedUnit());
    const ordered = direction === 1 ? [...all.slice(index + 1), ...all.slice(0, index + 1)] : [...all.slice(0, Math.max(index, 0)).reverse(), ...all.slice(Math.max(index, 0)).reverse()];
    const next = ordered.find((unit) => canSign(unit.unitId));
    if (next != null) showUnit(next.unitId);
  };

  const openThread = (place: string, anchor: HTMLElement | null, autoFocus = true, message?: MessagePlace) => setThread({ place, anchor, autoFocus, message });

  const newThreadButton = useRef<HTMLButtonElement>(null);
  /** Show the box that opens a thread on the register, beside the header's button for it. */
  const openNewThread = () => setThread({ place: null, anchor: newThreadButton.current, autoFocus: true });

  const headerRef = useRef<HTMLDivElement>(null);
  /** The header's row of the open thread at a place, if it shows one. */
  const threadRow = (place: string) =>
    Array.from(headerRef.current?.querySelectorAll<HTMLElement>("[data-thread-row]") ?? []).find((row) => row.dataset.threadRow === place);

  /** Close the open thread and give the focus back to its card or row, or to the button for the box that opens a thread on the register. */
  const closeThread = () => {
    const place = thread?.place;
    setThread(null);
    const opener =
      place == null
        ? newThreadButton.current
        : (cards().find((card) => card.dataset.unitCard === place) ?? threadRow(place)?.querySelector<HTMLElement>('[role="button"]'));
    giveFocus(opener, { preventScroll: true });
  };

  /** The unit with the focus, as the register last saw it, so the focus can go to the one in its place should it go. */
  const focusedUnitRef = useRef<string | null>(null);

  /**
   * The project hears where the focus is. A docked thread follows the card
   * that takes the focus; a thread shown over the register closes, as it does
   * on a click away.
   */
  const followFocus = (target: EventTarget) => {
    if (!(target instanceof HTMLElement)) return;
    const unitId = target.closest<HTMLElement>("[data-unit-card]")?.dataset.unitCard ?? null;
    focusedUnitRef.current = unitId;
    focused(unitId);
    if (thread == null) return;
    if (unitId == null || unitId === thread.place) return;
    setThread(threadForm === "docked" ? { place: unitId, anchor: null, autoFocus: false } : null);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || isEditable(event.target) || event.metaKey || event.ctrlKey || event.altKey) return;
    // Keys act wherever the focus is on the page, except in a dialog or menu outside the register, which has keys of its own.
    const inRegister = event.target instanceof Node && containerRef.current?.contains(event.target) === true;
    if (!inRegister && event.target instanceof Element && event.target.closest('[role="dialog"], [role="menu"], [role="listbox"]') != null) return;
    const unit = focusedUnit();
    switch (event.key) {
      case "g":
      case "G": {
        event.preventDefault();
        const all = cards();
        const target = event.key === "g" ? all[0] : all.at(-1);
        reveal(target);
        return;
      }
      case "J":
        event.preventDefault();
        moveToSignable(1);
        return;
      case "K":
        event.preventDefault();
        moveToSignable(-1);
        return;
      case "j":
      case "ArrowDown":
        event.preventDefault();
        move(1);
        return;
      case "k":
      case "ArrowUp":
        event.preventDefault();
        move(-1);
        return;
      case signShortcut.key:
        if (unit != null && canSign(unit)) {
          event.preventDefault();
          void sign(unit);
        }
        return;
      case returnShortcut.key:
        if (opener != null) {
          event.preventDefault();
          returnToOpener();
        }
        return;
      case registerThreadShortcut.key.toUpperCase():
        if (opensThreads) {
          event.preventDefault();
          openNewThread();
        }
        return;
      case threadShortcut.key:
        if (unit != null && ((opensThreads && module.unitState(unit) != null) || threadsAt(module, register, unit).length > 0 || (slots.resolvedThreads?.(unit).length ?? 0) > 0)) {
          event.preventDefault();
          const card = cards().find((candidate) => candidate.dataset.unitCard === unit);
          openThread(unit, card?.querySelector<HTMLElement>("[data-unit-actions]") ?? card ?? null);
        }
        return;
    }
  };

  // An item opened where it is named, or a unit or thread message returned
  // to by the browser's history, is revealed once its card shows; a thread
  // message, in its thread, opened beside the card.
  // A unit to reveal in another tab shows once its tab does, as does a
  // resolved thread whose unit is gone or that is on the register itself; an
  // open one is in the header.
  useEffect(() => {
    if (revealRequest == null) return;
    const requested = module.unitState(revealRequest.unitId);
    const removedMark = preview?.removed(register).find(({ unitId }) => unitId === revealRequest.unitId);
    const tab = requested != null && requested.register === register
      ? tabOf(requested)
      : (!openPlaces.includes(revealRequest.unitId) && resolvedThreads.some((resolved) => threadPlace(resolved) === revealRequest.unitId)) ||
          threadsOnlyNow.some(({ unitId }) => unitId === revealRequest.unitId)
        ? RESOLVED_TAB
        : removedMark == null
          ? null
          : tabOf({ kind: removedMark.unitKind, itemKind: removedMark.itemKind });
    if (tab != null) setShownTab(tab);
  }, [revealRequest, module, register, preview, openPlaces, resolvedThreads, threadsOnlyNow]);

  // The register itself takes the focus when asked to, such as when undo puts it there.
  const { registerFocusRequest, registerFocused } = useWorkflowNavigation();
  useEffect(() => {
    if (registerFocusRequest == null) return;
    registerFocused(registerFocusRequest);
    if (!staysPut(registerFocusRequest)) giveFocus(containerRef.current, { preventScroll: true });
  }, [registerFocusRequest, registerFocused]);

  // The focus is on the register until a unit takes it.
  useEffect(() => {
    if (focusedUnitRef.current == null) focused(null);
  }, [focused]);

  // When the unit with the focus is gone, such as removed by the coding
  // agent, the focus goes to the unit now in its place, else to the register;
  // while a thread shows over the register, or another overlay has the focus, it stays there.
  const shownBefore = useRef<{ module: WorkflowModule; units: string[] } | null>(null);
  useEffect(() => {
    const units = orderedUnits().map(({ unitId }) => unitId);
    const previous = shownBefore.current;
    shownBefore.current = { module, units };
    const unitId = focusedUnitRef.current;
    if (previous == null || previous.module !== module || unitId == null || module.unitState(unitId) != null) return;
    if (!previous.units.includes(unitId)) return;
    focusedUnitRef.current = null;
    if ((thread != null && threadForm !== "docked") || isFocusKept()) {
      focused(null);
      return;
    }
    const next = unitInPlaceOf(unitId, previous.units, (candidate) => module.unitState(candidate) != null);
    if (next == null) {
      giveFocus(containerRef.current, { preventScroll: true });
      focused(null);
    } else {
      showUnit(next);
      focused(next);
    }
  });
  // A thread message stays to reveal until its thread, once it shows, has given it the focus.
  const messageToFocus = revealRequest?.message ?? null;
  const messageFocused = useCallback(() => {
    if (revealRequest != null) revealed(revealRequest);
  }, [revealRequest, revealed]);
  const handledRequest = useRef<RevealRequest | null>(null);
  useEffect(() => {
    if (revealRequest == null || handledRequest.current === revealRequest) return;
    const { unitId, message } = revealRequest;
    if (message != null && module.unitState(unitId) == null && !registerThreads.some(({ id }) => id === message.threadId)) {
      handledRequest.current = revealRequest;
      revealed(revealRequest);
      return;
    }
    const card = cards().find((candidate) => candidate.dataset.unitCard === unitId);
    if (card == null) {
      // An open thread on the register itself or on a removed unit is a row of the header.
      const row = threadRow(unitId);
      if (row == null) return;
      handledRequest.current = revealRequest;
      if (message == null) {
        revealed(revealRequest);
        if (!staysPut(revealRequest)) giveFocus(row.querySelector<HTMLElement>('[role="button"]'));
      } else if (thread?.place !== unitId) {
        openThread(unitId, row, false);
      }
      return;
    }
    handledRequest.current = revealRequest;
    if (message == null) {
      revealed(revealRequest);
      reveal(card, { keepsFocus: staysPut(revealRequest) });
    } else if (thread?.place !== unitId) {
      reveal(card);
      openThread(unitId, card.querySelector<HTMLElement>("[data-unit-actions]") ?? card, false);
    }
  });

  const onKeyDownRef = useRef(onKeyDown);
  onKeyDownRef.current = onKeyDown;
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKeyDownRef.current(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  // The cards keep the same controls while the register stays editable or not, so
  // a change renders only the cards it changes; the handlers are the latest.
  const handlers = useRef({ openThread, requestEditor, sign });
  handlers.current = { openThread, requestEditor, sign };
  const controls = useMemo<CardControls>(
    () => ({
      openThread: (unitId, anchor) => handlers.current.openThread(unitId, anchor),
      edit: (itemId) => handlers.current.requestEditor({ register, kind: module.itemState(itemId)!.itemKind, itemId }),
      sign: (unitId) => void handlers.current.sign(unitId),
      editable,
      editsItem: (itemId) => preview == null && itemEditAllowed(slots.lock, itemId) && module.writeClosed(register, itemId, null) == null,
      opensThreads,
    }),
    [register, module, editable, opensThreads, preview, slots.lock],
  );
  const signableParts = (Object.entries(SIGNABLE_CATEGORY_LABELS) as [keyof typeof SIGNABLE_CATEGORY_LABELS, string][])
    .filter(([category]) => summary.signable[category] > 0)
    .map(([category, label]) => `${summary.signable[category]} ${label}`);
  if (summary.signable.coverages > 0) signableParts.push(`${summary.signable.coverages} ${summary.signable.coverages === 1 ? "coverage" : "coverages"}`);
  if (summary.signable.impacts > 0) signableParts.push(`${summary.signable.impacts} ${summary.signable.impacts === 1 ? "impact" : "impacts"}`);
  const items = units.filter((unit): unit is ItemState => unit.kind === "item");
  const signableShown = signableParts.length > 0;
  const progressBar = (
    <Stack direction="row" sx={{ alignItems: "center", gap: 1, flexGrow: 1 }}>
      <LinearProgress
        variant="determinate"
        value={summary.total === 0 ? 0 : (summary.approved / summary.total) * 100}
        color={summary.progress === "complete" ? "success" : "primary"}
        sx={{ flexGrow: 1, height: compact ? 6 : 10, borderRadius: 5 }}
      />
      <Typography variant="subtitle2" sx={{ whiteSpace: "nowrap" }}>
        {summary.approved} of {summary.total} approved
      </Typography>
      <Tooltip title="Previous signable unit (Shift+K)">
        <span><IconButton size="small" aria-label="Previous signable unit" disabled={!signableShown} onClick={() => moveToSignable(-1)}><KeyboardArrowUp fontSize="small" /></IconButton></span>
      </Tooltip>
      <Tooltip title="Next signable unit (Shift+J)">
        <span><IconButton size="small" aria-label="Next signable unit" disabled={!signableShown} onClick={() => moveToSignable(1)}><KeyboardArrowDown fontSize="small" /></IconButton></span>
      </Tooltip>
    </Stack>
  );
  /** The kind whose rules the Rules button shows: the shown one, or the first while a whole-register tab is shown. */
  const kindForRules = kindShown ? activeTab : firstKind;
  const rulesButton = (
    <Button size="small" startIcon={<MenuBook />} onClick={() => setRulesOpen(true)}>
      {definition.kinds.length > 1 ? `Rules of ${workflow.kind(kindForRules).plural.toLowerCase()}` : "Rules"}
    </Button>
  );
  /** The tabs holding a signable unit. */
  const tabsHoldingSignable = new Set(allUnits.filter((unit) => canSign(unit.unitId)).map((unit) => tabOf(unit)));
  /** A tab of units, counting them, marked while it holds something signable. */
  const unitsTab = (tab: string, label: string) => {
    const count = allUnits.filter((unit) => tabOf(unit) === tab).length;
    // While units are shown alone, a tab showing none of them goes, unless it is the one shown.
    if (alone != null && count === 0 && tab !== activeTab) return null;
    const attention = tabsHoldingSignable.has(tab) ? "holds signable units" : null;
    return (
      <Tab
        key={tab}
        value={tab}
        aria-label={`${label}, ${count}${attention == null ? "" : `, ${attention}`}`}
        label={<CountedLabel label={label} count={count} attention={attention} />}
        sx={{ minHeight: 40, textTransform: "none" }}
      />
    );
  };

  /** A resolved thread's card, which opens the threads at its place with the focus on its last message. */
  const threadCard = (resolved: Thread) => (
    <ThreadCard
      key={resolved.id}
      thread={resolved}
      marks={threadMarks.filter(({ threadId }) => threadId === resolved.id)}
      onOpen={(card) => openThread(threadPlace(resolved), card, false, { threadId: resolved.id, index: resolved.messages.length - 1 })}
    />
  );

  /**
   * The open thread: docked, in the page's dock column when it keeps one,
   * where nothing shows it while another module locks the page, as that
   * module shows its own thread there; else over the register, or beside it.
   */
  const threadShown = (view: ReactElement) => {
    if (threadForm !== "docked" || dock == null) return view;
    return slots.lock == null ? createPortal(view, dock) : null;
  };
  const returnLabel = opener?.place == null ? "Back" : `Back to ${module.unitShownLabel(opener.place.unitId)}`;

  return (
    <Stack direction="row" sx={{ flexGrow: 1, minWidth: 0, minHeight: 0 }}>
      {/* The header sits outside the items' scroller, so its height changing as it turns
          compact never moves the scroll position or the items under the person's eyes. */}
      <Stack onFocus={(event) => followFocus(event.target)} sx={{ flexGrow: 1, minWidth: 0, minHeight: 0 }}>
        <Stack
          ref={headerRef}
          spacing={compact ? 0.5 : 1}
          sx={{ flexShrink: 0, px: 2, pt: compact ? 1 : 2, pb: compact ? 1.5 : 2, borderBottom: 1, borderColor: compact ? "divider" : "transparent" }}
        >
          <Stack direction="row" sx={{ alignItems: "center", gap: 1, flexWrap: "wrap" }}>
            {opener != null && (
              <ActionTooltip name={returnLabel} shortcut={returnShortcut}>
                <Button size="small" startIcon={<ArrowBack />} onClick={returnToOpener}>
                  {returnLabel}
                </Button>
              </ActionTooltip>
            )}
            <Typography variant={compact ? "subtitle1" : "h5"}>{definition.label}</Typography>
            {rulesButton}
            {compact ? progressBar : <Box sx={{ flexGrow: 1 }} />}
            {summary.open != null && <Chip size={compact ? "small" : "medium"} label={summary.open ? "Open" : "Closed"} color={summary.open ? "primary" : "default"} variant="outlined" />}
            <Chip size={compact ? "small" : "medium"} label={REGISTER_PROGRESS_LABELS[summary.progress]} color={SIGNATURE_STATE_PALETTE[registerSignatureState(summary)]} />
          </Stack>
          {!compact && progressBar}
          <Stack direction="row" sx={{ alignItems: "center", gap: 1, flexWrap: "wrap" }}>
            <Typography variant="body2" color="text.secondary" sx={{ flexGrow: 1, minWidth: 0 }}>
              {signableParts.length === 0 ? "Nothing is signable." : `Signable: ${signableParts.join(", ")}.`}
              {threadsWaiting > 0 ? ` ${threadsWaiting} ${threadsWaiting === 1 ? "thread waits" : "threads wait"} for you.` : ""}
            </Typography>
            <Slot name="register" props={{ register, preview: preview != null }} />
            <ActionTooltip name="New thread on the register" shortcut={registerThreadShortcut}>
              <span>
                <Button
                  ref={newThreadButton}
                  size="small"
                  {...{ [THREAD_BUTTON]: true }}
                  startIcon={<AddComment />}
                  variant={thread != null && thread.place == null ? "contained" : "outlined"}
                  disabled={!opensThreads}
                  onClick={openNewThread}
                >
                  New thread
                </Button>
              </span>
            </ActionTooltip>
          </Stack>
          {/* The register's own open threads, then those another module shows here too; nothing while there are none. */}
          <Stack spacing={0.5} aria-label="Open threads" sx={{ "&:empty": { display: "none" } }}>
            {openPlaces.map((place) => (
              <ThreadRow key={place} register={register} place={place} onOpenHere={(anchor) => openThread(place, anchor)} />
            ))}
            <Slot name="registerThreads" props={{ register, preview: preview != null, tab: activeTab }} />
          </Stack>
          {waitingFor.length > 0 && !compact && (
            <Alert severity="info">
              Closed until {waitingFor.map((upstream) => workflow.register(upstream).label).join(" and ")} {waitingFor.length === 1 ? "is" : "are"} complete. Its work stays readable.
            </Alert>
          )}
          <Stack direction="row" sx={{ alignItems: "center", gap: 1, borderBottom: 1, borderColor: "divider" }}>
            <Tabs
              value={kindShown ? activeTab : false}
              onChange={(_event, tab: string) => setShownTab(tab)}
              variant="scrollable"
              scrollButtons="auto"
              aria-label="Kinds of item"
              sx={{ flexGrow: 1, minWidth: 0, minHeight: 40 }}
            >
              {definition.kinds.map((kind) => unitsTab(kind.kind, kind.plural))}
            </Tabs>
            <Divider orientation="vertical" flexItem sx={{ my: 1 }} />
            <Tabs
              value={kindShown ? false : activeTab}
              onChange={(_event, tab: string) => setShownTab(tab)}
              variant="scrollable"
              scrollButtons={false}
              aria-label="The whole register"
              sx={{ flexShrink: 1, minWidth: 0, minHeight: 40 }}
            >
              {wholeTabs.includes(COVERAGES_TAB) && unitsTab(COVERAGES_TAB, "Coverages")}
              {wholeTabs.includes(IMPACTS_TAB) && unitsTab(IMPACTS_TAB, "Impacts")}
              <Tab
                value={RESOLVED_TAB}
                aria-label={`Resolved threads, ${resolvedThreads.length}`}
                label={<CountedLabel label="Resolved" count={resolvedThreads.length} />}
                sx={{ minHeight: 40, textTransform: "none" }}
              />
            </Tabs>
          </Stack>
        </Stack>
        <Box ref={containerRef} tabIndex={-1} aria-label={definition.label} onScroll={onScroll} sx={{ flexGrow: 1, minHeight: 0, minWidth: 0, overflowY: "auto", px: 2, pb: 2, outline: "none" }}>
          <FrameScheduleProvider value={frames}>
          <Stack spacing={1.5}>
            {cardsOf(items, marksIn(activeTab), (state) => <ItemCard key={state.unitId} state={state} controls={controls} />)}
            {kindShown && items.length + marksIn(activeTab).length === 0 && (
              <Typography variant="body2" color="text.secondary">No {workflow.kind(activeTab).plural.toLowerCase()}.</Typography>
            )}
            {editable && kindShown && (
              <Stack direction="row" sx={{ gap: 1, flexWrap: "wrap" }}>
                {definition.kinds
                  .filter((kind) => kind.kind === activeTab && (!kind.single || !module.activeItems(register).some((item) => item.kind === kind.kind)))
                  .map((kind) => (
                    <Button key={kind.kind} startIcon={<Add />} variant={editor?.itemId == null && editor?.kind === kind.kind ? "contained" : "outlined"} onClick={() => requestEditor({ register, kind: kind.kind, itemId: null })}>
                      Add {kind.label.toLowerCase()}
                    </Button>
                  ))}
              </Stack>
            )}

            {activeTab === COVERAGES_TAB && cardsOf(coverages, marksIn(COVERAGES_TAB), (state) => <CoverageCard key={state.unitId} state={state} controls={controls} />)}
            {activeTab === COVERAGES_TAB && coverages.length + marksIn(COVERAGES_TAB).length === 0 && (
              <Typography variant="body2" color="text.secondary">No coverages.</Typography>
            )}
            {activeTab === IMPACTS_TAB && cardsOf(impacts, marksIn(IMPACTS_TAB), (state) => <ImpactCard key={state.unitId} state={state} controls={controls} />)}
            {activeTab === IMPACTS_TAB && impacts.length + marksIn(IMPACTS_TAB).length === 0 && (
              <Typography variant="body2" color="text.secondary">No impacts.</Typography>
            )}
            {activeTab === RESOLVED_TAB && resolvedThreads.length + threadsOnlyNow.length === 0 && (
              <Typography variant="body2" color="text.secondary">No resolved threads.</Typography>
            )}
            {activeTab === RESOLVED_TAB && resolvedThreads.length + threadsOnlyNow.length > 0 && (
              <Box sx={THREAD_GRID}>
                {resolvedThreads.map(threadCard)}
                {threadsOnlyNow.map((mark) => (
                  <Box
                    key={mark.threadId}
                    data-unit-card={mark.unitId}
                    tabIndex={0}
                    sx={{ p: 1.5, border: 1, borderStyle: "dashed", borderColor: "error.main", borderRadius: 1, outline: "none", "&:focus-visible": { boxShadow: (theme) => `0 0 0 2px ${theme.vars.palette.primary.main}` } }}
                  >
                    <Typography variant="subtitle2">{mark.label}, removed</Typography>
                    <Typography variant="body2" sx={{ color: "text.secondary", whiteSpace: "pre-wrap" }}>
                      {mark.text}
                    </Typography>
                    <ThreadMarkNote mark={mark} />
                  </Box>
                ))}
              </Box>
            )}
          </Stack>
          </FrameScheduleProvider>
          <Typography variant="caption" color="text.secondary" sx={{ display: "block", mt: 3 }}>
            Keyboard: j or ↓ next, k or ↑ previous, Shift+J or Shift+K next or previous signable, g first, Shift+G last, s sign and go to the next signable, c open the thread or start one, Shift+C new thread on the register, Esc close it.
          </Typography>
          {rulesOpen && <RulesDialog register={register} initialKind={kindForRules} onClose={() => setRulesOpen(false)} />}
        </Box>
      </Stack>
      {thread != null && threadShown(

        <ThreadView
          register={register}
          place={thread.place}
          form={threadForm}
          anchor={thread.anchor}
          editable={changeable}
          autoFocus={thread.autoFocus}
          focusMessage={messageToFocus ?? thread.message ?? null}
          onMessageFocused={messageFocused}
          onShow={(place) => setThread({ ...thread, place })}
          onDock={() => setChosenForm("docked")}
          onClose={() => {
            if (threadForm === "docked") setChosenForm("overlay");
            closeThread();
          }}
        />
      )}
      {editor != null && (
        <ItemEditor
          key={`${editor.kind}:${editor.itemId ?? "new"}`}
          target={editor}
          full={narrow}
          confirmingDiscard={pendingEditor != null}
          onSaved={() => {
            editorDirty.current = false;
            setPendingEditor(null);
            setEditor(null);
          }}
          onCancel={() => requestEditor(null)}
          onDiscard={() => {
            editorDirty.current = false;
            setEditor(pendingEditor?.next ?? null);
            setPendingEditor(null);
          }}
          onKeepEditing={() => setPendingEditor(null)}
          onDirtyChange={onEditorDirtyChange}
        />
      )}
    </Stack>
  );
});

export default RegisterView;
