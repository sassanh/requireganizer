"use client";

import { Box, Chip, Link, Stack, type Theme, Tooltip, Typography, useTheme } from "@mui/material";
import { observer } from "mobx-react-lite";
import { createContext, type FocusEvent, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent, type ReactNode, useContext, useEffect, useId, useMemo, useRef, useState } from "react";

import { type NamedItem, type OutOfDateCause } from "../module";
import { mentionedName } from "../nameForms";
import { LINK_REASON_LABELS, type LinkReason, REMOVED_ITEM } from "../units";
import { type MessagePlace, placeOf, unitOpenerContext, useNamingModule, useOpenUnit, useWorkflowView, workflowViewContext } from "./context";
import { SIGNATURE_STATE_CHIP_VARIANT, SIGNATURE_STATE_PALETTE, signatureStateOf } from "./signatureState";
import VersionDiff from "./VersionDiff";
import WrittenText from "./WrittenText";

/**
 * How the page shows an item: by its name where its kind gives its items
 * names, else by its code, "Module/CODE" for an item of a module other than
 * the one it is named from; or "a removed item" once it no longer exists.
 */
export function useItemName(): (id: string) => string {
  const naming = useNamingModule();
  return (id) => naming.shownNameOf(id) ?? REMOVED_ITEM;
}

/** How a marked mention in the message box reads as plain words, such as once copied: by its item's code as the thread's own module names it, "Module/CODE" for an item of another module, wherever the thread shows. */
export function useMentionName(): (id: string) => string {
  const { module } = useWorkflowView();
  return (id) => module.itemNameOf(id) ?? REMOVED_ITEM;
}

/**
 * An item as a chip or a mention reads: its name, then `detail`, such
 * as the name an items field shows, then each reason it makes an out-of-date
 * item out of date, such as "REQ-40 · not approved".
 */
export function useItemLabel(): (id: string, options?: { detail?: string; reasons?: readonly LinkReason[] }) => string {
  const naming = useNamingModule();
  return (id, { detail, reasons = [] } = {}) => {
    const named = naming.namedItem(id);
    if (named == null) return REMOVED_ITEM;
    const name = detail == null || detail === named.code || detail === named.shownName ? named.shownName : `${named.shownName} ${detail}`;
    return reasons.length === 0 ? name : `${name} · ${reasons.map((reason) => LINK_REASON_LABELS[reason]).join(" and ")}`;
  };
}

/** A named item at a glance: its code, kind, how it changed when that is known, its text, register, and whether it is approved or signable. */
function ItemPreview({ item, change }: { item: NamedItem; change: OutOfDateCause["change"] }) {
  return (
    <Stack spacing={0.5} sx={{ py: 0.5 }}>
      <Stack direction="row" sx={{ alignItems: "baseline", gap: 1 }}>
        <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>{item.shownName}</Typography>
        {item.shownName !== item.name && <Typography variant="caption">{item.name}</Typography>}
        <Typography variant="caption">{item.labels.kind}</Typography>
      </Stack>
      {change != null && <VersionDiff kind={item.kind} signed={change.from} current={change.to} caption="Since the version referenced here" />}
      <WrittenText text={item.text} />
      <Typography variant="caption">
        {item.labels.register} · {item.approved ? "Approved" : item.removed ? "Removed" : item.signable ? "Signable" : "Not approved"}
      </Typography>
    </Stack>
  );
}

/** How long the pointer rests on a chip or mention before its preview shows, as MUI's tooltip waits. */
const PREVIEW_DELAY_MS = 100;

interface ItemPreviews {
  /** Show what `content` gives beside `anchor`, a chip or mention, shortly after the pointer moves on it, or at once on keyboard focus. */
  show(anchor: HTMLElement, content: () => ReactNode, at: "pointer" | "focus"): void;
  /** Take the preview of `anchor` away, if it shows or is about to: shortly once the pointer leaves it, at once otherwise. */
  hide(anchor: HTMLElement, at: "pointer" | "focus"): void;
}

const itemPreviewContext = createContext<ItemPreviews | null>(null);

/**
 * The one preview every item chip and mention of the page shows its item in:
 * MUI's tooltip, beside whichever one the pointer rests on or the keyboard
 * focuses. A register shows hundreds of them, and a tooltip of each one's own
 * would cost more to render than all the rest of its card. The pointer may
 * move from the chip or mention onto the preview, which stays while the
 * pointer is on it or on a preview opened from it, so its text can be
 * selected and its own chips and mentions previewed. Scrolling opens none:
 * a chip or mention that comes under a pointer that rests is previewed only
 * once the pointer moves on it, and scrolling one away takes the preview the
 * pointer opened with it, so that a preview never gets in the way of the
 * scrolling.
 */
export function ItemPreviewProvider({ children }: { children: ReactNode }) {
  const id = useId();
  // How long a preview stays once the pointer leaves its chip or mention or the preview, so the pointer can cross between them, as MUI's tooltip waits.
  const leaveDelay = useTheme().transitions.duration.shortest;
  const [shown, setShown] = useState<{ anchor: HTMLElement; content: ReactNode; at: "pointer" | "focus" } | null>(null);
  /** The chip or mention whose preview shows, as `shown` has it. */
  const showing = useRef<HTMLElement | null>(null);
  /** What happens next to the preview of a chip or mention, once the pointer has been on it or off it long enough. */
  const next = useRef<{ anchor: HTMLElement; opens: boolean; timer: ReturnType<typeof setTimeout> } | null>(null);
  /** Where the pointer is on the screen, and whether it came there with its last event: a browser also sends one when scrolling moves the page under a pointer that rests. */
  const pointer = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  useEffect(() => {
    const note = ({ screenX: x, screenY: y }: globalThis.MouseEvent) => {
      const last = pointer.current;
      pointer.current = { x, y, moved: last == null || last.x !== x || last.y !== y };
    };
    // Before any chip or mention reads it.
    document.addEventListener("mousemove", note, { capture: true });
    return () => document.removeEventListener("mousemove", note, { capture: true });
  }, []);
  const previews = useMemo(() => {
    const cancel = () => {
      if (next.current != null) clearTimeout(next.current.timer);
      next.current = null;
    };
    const later = (anchor: HTMLElement, opens: boolean, delay: number, change: () => void) => {
      cancel();
      const timer = setTimeout(() => {
        next.current = null;
        change();
      }, delay);
      next.current = { anchor, opens, timer };
    };
    const close = (anchor: HTMLElement) => {
      if (showing.current !== anchor) return;
      showing.current = null;
      setShown(null);
    };
    return {
      show: (anchor: HTMLElement, content: () => ReactNode, at: "pointer" | "focus") => {
        const open = () => {
          showing.current = anchor;
          setShown({ anchor, content: content(), at });
        };
        if (at === "pointer") {
          if (pointer.current?.moved !== true) return;
          // It shows already, so it stays.
          if (showing.current === anchor) return cancel();
          if (next.current?.anchor === anchor && next.current.opens) return;
          return later(anchor, true, PREVIEW_DELAY_MS, open);
        }
        cancel();
        open();
      },
      hide: (anchor: HTMLElement, at: "pointer" | "focus") => {
        if (at === "pointer") return later(anchor, false, leaveDelay, () => close(anchor));
        if (next.current?.anchor === anchor) cancel();
        close(anchor);
      },
      /** Keeps the preview while the pointer is on it. */
      stay: cancel,
      /** Takes away the preview of a chip or mention, or the one about to show, whatever opened it. */
      drop: (anchor: HTMLElement) => {
        if (next.current?.anchor === anchor) cancel();
        close(anchor);
      },
      /** The chip or mention whose preview is about to show. */
      about: () => (next.current?.opens === true ? next.current.anchor : null),
    } satisfies ItemPreviews & { stay: () => void; drop: (anchor: HTMLElement) => void; about: () => HTMLElement | null };
  }, [leaveDelay]);
  useEffect(() => previews.stay, [previews]);

  // Scrolling moves the chip or mention away from the pointer. One the keyboard focused stays, as focusing it can scroll it into view.
  const openedByPointer = shown?.at === "pointer" ? shown.anchor : null;
  useEffect(() => {
    const dropScrolled = ({ target }: Event) => {
      for (const anchor of [previews.about(), openedByPointer]) if (anchor != null && target instanceof Node && target.contains(anchor)) previews.drop(anchor);
    };
    document.addEventListener("scroll", dropScrolled, { capture: true, passive: true });
    return () => document.removeEventListener("scroll", dropScrolled, { capture: true });
  }, [previews, openedByPointer]);

  // The chip or mention is described by its preview while it shows, and Escape takes the preview away, as for MUI's tooltip.
  useEffect(() => {
    if (shown == null) return;
    const { anchor } = shown;
    anchor.setAttribute("aria-describedby", id);
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") previews.drop(anchor);
    };
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      anchor.removeAttribute("aria-describedby");
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [shown, id, previews]);

  return (
    <itemPreviewContext.Provider value={previews}>
      {children}
      {shown != null && (
        <Tooltip
          id={id}
          open
          // A chip or mention in the preview previews its item in a preview of its own, above this one.
          title={<ItemPreviewProvider>{shown.content}</ItemPreviewProvider>}
          describeChild
          slotProps={{
            tooltip: { sx: { maxWidth: 440 } },
            popper: { anchorEl: shown.anchor, onMouseEnter: previews.stay, onMouseLeave: () => previews.hide(shown.anchor, "pointer") },
          }}
        >
          <Box component="span" sx={{ display: "none" }} />
        </Tooltip>
      )}
    </itemPreviewContext.Provider>
  );
}

/**
 * Hovering or focusing the element naming an item previews `content`; returns the element's handlers. The preview goes should the element go.
 * The preview shows where its provider is, which may be in another module than the element, or in none, such as a list of every module's
 * threads; it reads items in the element's own module and opens them from there, as the element does, wherever its provider is.
 */
function usePreview(content: () => ReactNode) {
  const previews = useContext(itemPreviewContext);
  if (previews == null) throw new Error("An item chip or mention must be inside an item preview provider.");
  const view = useContext(workflowViewContext);
  const openUnit = useContext(unitOpenerContext);
  const inOwnModule = (node: ReactNode) => (
    <workflowViewContext.Provider value={view}>
      <unitOpenerContext.Provider value={openUnit}>{node}</unitOpenerContext.Provider>
    </workflowViewContext.Provider>
  );
  const anchor = useRef<HTMLElement | null>(null);
  useEffect(
    () => () => {
      if (anchor.current != null) previews.hide(anchor.current, "focus");
    },
    [previews],
  );
  const show = (element: HTMLElement, at: "pointer" | "focus") => {
    anchor.current = element;
    previews.show(element, () => inOwnModule(content()), at);
  };
  return {
    onMouseMove: (event: MouseEvent<HTMLElement>) => show(event.currentTarget, "pointer"),
    onMouseLeave: (event: MouseEvent<HTMLElement>) => previews.hide(event.currentTarget, "pointer"),
    // Only focus the keyboard gave, as MUI's tooltip opens: a click focuses the element too.
    onFocus: (event: FocusEvent<HTMLElement>) => {
      if (event.currentTarget.matches(":focus-visible")) show(event.currentTarget, "focus");
    },
    onBlur: (event: FocusEvent<HTMLElement>) => previews.hide(event.currentTarget, "focus"),
  };
}

/**
 * What naming an item does, as a chip or a mention: the item, or null once
 * it is removed; the handlers that preview it, none for a removed item whose
 * text is not kept; and opening it in its register and module, null where it
 * does not open, as an item of a module that takes no part in the project
 * never does; `previewOnly` says it then still takes the focus, for its
 * preview alone. With `change`, the preview shows how the item changed. With
 * `as`, it opens the item's coverage or an impact on it instead; with
 * `thread`, opening it opens that thread there.
 */
function useItemNaming(
  itemId: string,
  {
    change = null,
    opens = true,
    as = null,
    thread = null,
    text = null,
  }: { change?: OutOfDateCause["change"]; opens?: boolean; as?: ItemChipTarget | null; thread?: MessagePlace | null; text?: string | null },
) {
  const { module } = useWorkflowView();
  const naming = useNamingModule();
  const openUnit = useOpenUnit();
  const named = module.namedItem(itemId);
  const removedText = named == null ? (text ?? module.removedItemText(itemId)) : null;
  // The preview names the item as the page around it does; opening it goes by the module it is read in.
  const shown = naming.namedItem(itemId) ?? named;
  const preview = usePreview(() => (shown == null ? <WrittenText text={removedText ?? ""} /> : <ItemPreview item={shown} change={change} />));
  const target = as ?? (named == null ? null : { unitId: named.id, register: named.register });
  const previewOnly = opens && named?.takesPart === false;
  return {
    named,
    shown,
    previewOnly,
    preview: named == null && removedText == null ? {} : preview,
    open:
      !opens || previewOnly || target == null
        ? null
        : (event: { currentTarget: Element }) =>
            openUnit({ module: named?.module?.id ?? null, register: target.register, unitId: target.unitId, message: thread }, placeOf(event.currentTarget)),
  };
}

/** The ring around a mention, or a chip that only previews its item, the keyboard focused. */
const FOCUS_RING = { outline: (theme: Theme) => `2px solid ${theme.vars.palette.primary.main}`, outlineOffset: 1 };

/** The coverage of an item or an impact on it, which an item chip can stand for. */
interface ItemChipTarget {
  kind: "coverage" | "impact";
  unitId: string;
  register: string;
}

/**
 * Every place the page lists an item on its own shows it as this chip:
 * hovering or focusing it previews the item, in the page's one item preview,
 * which lets the pointer through to the chips beneath it, and clicking it or
 * pressing Enter on it opens the item in its register and module, unless
 * that module takes no part in the project, such as an archived one. Its colour
 * shows the item's own state: green once it is approved, orange while it is
 * signable, and the normal grey otherwise. With `reasons`, the label says why
 * the item makes the item naming it out of date; with `change`, the preview
 * shows how the item changed. With `as`, it stands for the item's coverage or
 * an impact on it, which it names and opens instead; with `thread`, opening
 * it opens that thread there; with `onOpen`, clicking it does that instead
 * of opening anything.
 */
const ItemChip = observer(function ItemChip({
  itemId,
  detail,
  reasons = [],
  change = null,
  opens = true,
  as = null,
  thread = null,
  parked = null,
  onOpen,
  onDelete,
}: {
  itemId: string;
  detail?: string;
  reasons?: readonly LinkReason[];
  change?: OutOfDateCause["change"];
  /** False where opening the item would leave work behind, such as in an editor. */
  opens?: boolean;
  as?: ItemChipTarget | null;
  /** The thread opening it opens, with the focus on that message. */
  thread?: MessagePlace | null;
  /** What clicking it does in place of opening it, such as opening a thread right where the chip is. */
  onOpen?: (chip: HTMLElement) => void;
  onDelete?: (event: unknown) => void;
  /** An item the project does not hold, which a parked cascade would bring back: its label, and its text, which the preview shows as a removed item's. */
  parked?: { label: string; text: string } | null;
}) {
  const label = useItemLabel();
  const { named, preview, previewOnly, open } = useItemNaming(itemId, { change, opens, as, thread, text: parked?.text ?? null });
  const state = signatureStateOf(named?.approved === true, named?.signable === true);
  const shownLabel = `${as == null ? "" : as.kind === "coverage" ? "Coverage of " : "Impact of "}${named == null && parked != null ? parked.label : label(itemId, { detail, reasons })}`;
  return (
    <Chip
      size="small"
      variant={SIGNATURE_STATE_CHIP_VARIANT[state]}
      color={SIGNATURE_STATE_PALETTE[state]}
      {...preview}
      {...(previewOnly && onOpen == null ? { tabIndex: 0, sx: { "&:focus-visible": FOCUS_RING } } : {})}
      label={shownLabel}
      onClick={onOpen != null ? (event: MouseEvent<HTMLElement>) => onOpen(event.currentTarget) : (open ?? undefined)}
      onDelete={onDelete}
    />
  );
});

/**
 * A marked mention inside running text, such as an item's text or a thread
 * message: the item's name, in the form `form` gives where its kind gives
 * its name forms, as a link in the sentence, in its font, size and line
 * height, or "a removed item" in grey once the item is removed.
 * Hovering or focusing it previews the item, as a chip does, and clicking it
 * or pressing Enter on it opens the item in its register and module, unless
 * that module takes no part in the project.
 */
export const ItemMention = observer(function ItemMention({
  itemId,
  form = null,
  opens = true,
}: {
  itemId: string;
  /** The form of the item's name the mention gives, as written; null for none. */
  form?: string | null;
  /** False where opening the item would leave work behind, such as in an editor. */
  opens?: boolean;
}) {
  const { named, shown, preview, previewOnly, open } = useItemNaming(itemId, { opens });
  const mentioned = shown == null ? REMOVED_ITEM : mentionedName(shown, form);
  const opening =
    open == null || named == null
      ? { component: "span" as const, ...(previewOnly ? { tabIndex: 0 } : {}) }
      : {
          component: "a" as const,
          // Opening an item has no address to link to, so the anchor is a link by its role, and takes the focus and Enter itself.
          role: "link",
          tabIndex: 0,
          "aria-label": `${named.labels.kind} ${mentioned}`,
          onClick: open,
          onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            open(event);
          },
        };
  return (
    <Link
      {...opening}
      {...preview}
      variant="inherit"
      color={named == null ? "text.secondary" : "inherit"}
      underline={named == null ? "none" : "hover"}
      sx={[
        {
          cursor: open == null ? "default" : "pointer",
          borderRadius: 0.5,
          textDecorationThickness: "1px",
          textUnderlineOffset: "0.2em",
          "&:hover, &:focus-visible": { color: "primary.main" },
          "&:focus-visible": FOCUS_RING,
        },
        // On a light page the link's color is close to the text's, so it is used whole on slightly heavier text; on a dark page it stands out, so it is softened toward the text's.
        named != null && ((theme) => ({ color: "primary.main", fontWeight: 500, ...theme.applyStyles("dark", { color: `color-mix(in srgb, ${theme.vars.palette.primary.main} 65%, ${theme.vars.palette.text.primary})`, fontWeight: "inherit" }) })),
      ]}
    >
      {mentioned}
    </Link>
  );
});

/** An item offered in a list to choose from: its chip, with `code` beside it where the list gives one, then its whole text, wrapped rather than cut. */
export const ItemOption = observer(function ItemOption({ itemId, code = null }: { itemId: string; code?: string | null }) {
  const { module } = useWorkflowView();
  const named = module.namedItem(itemId);
  return (
    <Stack direction="row" sx={{ gap: 1, alignItems: "baseline", minWidth: 0 }}>
      <ItemChip itemId={itemId} opens={false} />
      {named != null && (
        <Box sx={{ minWidth: 0 }}>
          {code != null && <Typography variant="caption" color="text.secondary">{code}</Typography>}
          <WrittenText text={named.text} />
        </Box>
      )}
    </Stack>
  );
});

export default ItemChip;
