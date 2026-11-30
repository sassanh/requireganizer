"use client";

import { Box, Chip, Stack, Tooltip, Typography } from "@mui/material";
import { observer } from "mobx-react-lite";
import { createContext, type FocusEvent, type MouseEvent, type ReactNode, useContext, useEffect, useId, useMemo, useRef, useState } from "react";

import type { NamedItem, OutOfDateCause } from "../module";
import { LINK_REASON_LABELS, type LinkReason, REMOVED_ITEM } from "../units";
import { type MessagePlace, placeOf, useOpenUnit, useWorkflowView } from "./context";
import { SIGNATURE_STATE_CHIP_VARIANT, SIGNATURE_STATE_PALETTE, signatureStateOf } from "./signatureState";
import VersionDiff from "./VersionDiff";
import WrittenText from "./WrittenText";

/**
 * How the page shows an item: by its name where its kind gives its items
 * names, else by its code, "Module/CODE" for an item of another module; or
 * "removed item" once it no longer exists.
 */
export function useItemName(): (id: string) => string {
  const { module } = useWorkflowView();
  return (id) => module.shownNameOf(id) ?? REMOVED_ITEM;
}

/** The code a marked mention in a thread message is sent with, which the module checks against its id: "Module/CODE" for an item of another module. */
export function useMentionName(): (id: string) => string {
  const { module } = useWorkflowView();
  return (id) => module.itemNameOf(id) ?? REMOVED_ITEM;
}

/** A named item's name as the page shows it wherever it names the item: after its kind's mark, if it has one. */
export function markedName(named: Pick<NamedItem, "mark" | "shownName">): string {
  return named.mark == null ? named.shownName : `${named.mark} ${named.shownName}`;
}

/**
 * An item as a chip reads: its marked name, then `detail`, such as the name an
 * items field shows, then each reason it makes an out-of-date item out of
 * date, such as "REQ-40 · not approved".
 */
export function useItemLabel(): (id: string, options?: { detail?: string; reasons?: readonly LinkReason[] }) => string {
  const { module } = useWorkflowView();
  return (id, { detail, reasons = [] } = {}) => {
    const named = module.namedItem(id);
    if (named == null) return REMOVED_ITEM;
    const name = detail == null || detail === named.code || detail === named.shownName ? markedName(named) : `${markedName(named)} ${detail}`;
    return reasons.length === 0 ? name : `${name} · ${reasons.map((reason) => LINK_REASON_LABELS[reason]).join(" and ")}`;
  };
}

/** A named item at a glance: its code, kind, how it changed when that is known, its text, register, and whether it is approved or signable. */
function ItemPreview({ item, change }: { item: NamedItem; change: OutOfDateCause["change"] }) {
  return (
    <Stack spacing={0.5} sx={{ py: 0.5 }}>
      <Stack direction="row" sx={{ alignItems: "baseline", gap: 1 }}>
        <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>{markedName(item)}</Typography>
        {item.shownName !== item.name && <Typography variant="caption">{item.name}</Typography>}
        <Typography variant="caption">{item.labels.kind}</Typography>
      </Stack>
      {change != null && <VersionDiff kind={item.kind} signed={change.from} current={change.to} caption="Since the version referenced here" />}
      <WrittenText text={item.text} />
      <Typography variant="caption">
        {item.labels.register} · {item.approved ? "Approved" : item.phase === "removed" ? "Removed" : item.signable ? "Signable" : "Not approved"}
      </Typography>
    </Stack>
  );
}

/** How long the pointer rests on a chip before its preview shows, as MUI's tooltip waits. */
const PREVIEW_DELAY_MS = 100;

interface ItemPreviews {
  /** Show `content` beside the chip `anchor` once the pointer rests on it, or at once on keyboard focus. */
  show(anchor: HTMLElement, content: ReactNode, at: "pointer" | "focus"): void;
  /** Take the preview of `anchor` away, if it shows or is about to. */
  hide(anchor: HTMLElement): void;
}

const itemPreviewContext = createContext<ItemPreviews | null>(null);

/**
 * The one preview every item chip of the page shows its item in: MUI's
 * tooltip, beside whichever chip the pointer rests on or the keyboard
 * focuses. A register shows hundreds of chips, and a tooltip of each chip's own
 * would cost more to render than all the rest of its card.
 */
export function ItemPreviewProvider({ children }: { children: ReactNode }) {
  const id = useId();
  const [shown, setShown] = useState<{ anchor: HTMLElement; content: ReactNode } | null>(null);
  /** The chip whose preview shows once the pointer has rested on it long enough. */
  const pending = useRef<{ anchor: HTMLElement; timer: ReturnType<typeof setTimeout> } | null>(null);
  const cancel = () => {
    if (pending.current != null) clearTimeout(pending.current.timer);
    pending.current = null;
  };
  const previews = useMemo<ItemPreviews>(
    () => ({
      show: (anchor, content, at) => {
        cancel();
        const open = () => {
          pending.current = null;
          setShown({ anchor, content });
        };
        if (at === "focus") open();
        else pending.current = { anchor, timer: setTimeout(open, PREVIEW_DELAY_MS) };
      },
      hide: (anchor) => {
        if (pending.current?.anchor === anchor) cancel();
        setShown((current) => (current?.anchor === anchor ? null : current));
      },
    }),
    [],
  );
  useEffect(() => cancel, []);

  // The chip is described by its preview while it shows, and Escape takes the preview away, as for MUI's tooltip.
  useEffect(() => {
    if (shown == null) return;
    const { anchor } = shown;
    anchor.setAttribute("aria-describedby", id);
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setShown(null);
    };
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      anchor.removeAttribute("aria-describedby");
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [shown, id]);

  return (
    <itemPreviewContext.Provider value={previews}>
      {children}
      {shown != null && (
        <Tooltip id={id} open title={shown.content} describeChild disableInteractive slotProps={{ tooltip: { sx: { maxWidth: 440 } }, popper: { anchorEl: shown.anchor } }}>
          <Box component="span" sx={{ display: "none" }} />
        </Tooltip>
      )}
    </itemPreviewContext.Provider>
  );
}

/** Hovering or focusing the chip `content` belongs to previews it; returns the chip's handlers, with the ref that takes it away should the chip go. */
function usePreview(content: () => ReactNode) {
  const previews = useContext(itemPreviewContext);
  if (previews == null) throw new Error("An item chip must be inside an item preview provider.");
  const chip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = chip.current;
    return () => {
      if (element != null) previews.hide(element);
    };
  }, [previews]);
  return {
    ref: chip,
    onMouseEnter: (event: MouseEvent<HTMLElement>) => previews.show(event.currentTarget, content(), "pointer"),
    onMouseLeave: (event: MouseEvent<HTMLElement>) => previews.hide(event.currentTarget),
    // Only focus the keyboard gave, as MUI's tooltip opens: a click focuses the chip too.
    onFocus: (event: FocusEvent<HTMLElement>) => {
      if (event.currentTarget.matches(":focus-visible")) previews.show(event.currentTarget, content(), "focus");
    },
    onBlur: (event: FocusEvent<HTMLElement>) => previews.hide(event.currentTarget),
  };
}

/**
 * Every place the page names an item shows it as this chip: hovering or
 * focusing it previews the item, in the page's one item preview, which lets
 * the pointer through to the chips beneath it, and clicking it or pressing
 * Enter on it opens the item in its register and module. Its colour shows the
 * item's own state: green once it is approved, orange while it is signable,
 * and the normal grey otherwise. With `reasons`, the label says why the item
 * makes the item naming it out of date; with `change`, the preview shows how
 * the item changed. With `as`, it stands for the item's coverage or an
 * impact on it, which it names and opens instead; with `thread`, opening
 * it opens that thread there.
 */
const ItemChip = observer(function ItemChip({
  itemId,
  detail,
  reasons = [],
  change = null,
  opens = true,
  as = null,
  thread = null,
  onDelete,
}: {
  itemId: string;
  detail?: string;
  reasons?: readonly LinkReason[];
  change?: OutOfDateCause["change"];
  /** False where opening the item would leave work behind, such as in an editor. */
  opens?: boolean;
  as?: { kind: "coverage" | "impact"; unitId: string; register: string } | null;
  /** The thread opening it opens, with the focus on that message. */
  thread?: MessagePlace | null;
  onDelete?: (event: unknown) => void;
}) {
  const { module } = useWorkflowView();
  const openUnit = useOpenUnit();
  const label = useItemLabel();
  const named = module.namedItem(itemId);
  const state = signatureStateOf(named?.approved === true, named?.signable === true);
  const look = { size: "small", variant: SIGNATURE_STATE_CHIP_VARIANT[state], color: SIGNATURE_STATE_PALETTE[state] } as const;
  const removedText = named == null ? module.removedItemText(itemId) : null;
  const preview = usePreview(() => (named == null ? <WrittenText text={removedText ?? ""} /> : <ItemPreview item={named} change={change} />));
  const shownLabel = `${as == null ? "" : as.kind === "coverage" ? "Coverage of " : "Impact of "}${label(itemId, { detail, reasons })}`;
  const target = as ?? (named == null ? null : { unitId: named.id, register: named.register });
  const open = (event: MouseEvent<HTMLElement>) => {
    if (target != null) openUnit({ module: named?.module?.id ?? null, register: target.register, unitId: target.unitId, message: thread }, placeOf(event.currentTarget));
  };
  return (
    <Chip
      {...look}
      {...(named == null && removedText == null ? {} : preview)}
      label={shownLabel}
      onClick={opens && target != null ? open : undefined}
      onDelete={onDelete}
    />
  );
});

/** An item offered in a list to choose from: its chip, then its whole text, wrapped rather than cut. */
export const ItemOption = observer(function ItemOption({ itemId }: { itemId: string }) {
  const { module } = useWorkflowView();
  const named = module.namedItem(itemId);
  return (
    <Stack direction="row" sx={{ gap: 1, alignItems: "baseline", minWidth: 0 }}>
      <ItemChip itemId={itemId} opens={false} />
      {named != null && <Box sx={{ minWidth: 0 }}><WrittenText text={named.text} /></Box>}
    </Stack>
  );
});

export default ItemChip;
