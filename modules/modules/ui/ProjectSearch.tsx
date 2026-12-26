"use client";

import { Search } from "@mui/icons-material";
import { Box, IconButton, InputAdornment, List, ListItemButton, Paper, Popper, Stack, TextField, Typography } from "@mui/material";
import { computed } from "mobx";
import { observer } from "mobx-react-lite";
import { type KeyboardEvent, memo, useCallback, useDeferredValue, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";

import { ActionTooltip } from "actions/ActionHint";
import InModule from "components/InModule";
import { isEditableTarget, isOverlayTarget, type ShortcutBinding, useShortcut } from "hooks/shortcuts";
import { requestPlace } from "lib/placeRequests";
import { PRODUCT_LEVEL_ID, PRODUCT_LEVEL_LINKED_NAME, scopeDisplayName, scopeIdsInPageOrder } from "modules";
import { useProject } from "projectContext";
import type { Store } from "store";
import { search, type SearchEntry, searchEntry } from "workflow";
import { ItemOption, ItemPreviewProvider } from "workflow/ui";

import { searchShortcut } from "./shortcuts";

/** How many results show at once; typing more narrows them. */
const SHOWN = 50;

/** What a search of the project finds: an item in its module or the product level, or a module. */
type Found = { kind: "item"; scopeId: string; itemId: string } | { kind: "module"; id: string; name: string };

const keyOf = (found: Found): string => (found.kind === "item" ? found.itemId : found.id);

/** The items of a scope as a thread message may mention them, to search, where the project names it `name` and writes `linkedName` before its codes. */
function itemEntries(store: Store, scopeId: string, name: string | null, linkedName: string): SearchEntry<Found>[] {
  return store.mentionCandidatesAs(linkedName).map(({ id, ownCode, name: itemName, foundBy }) => {
    const text = store.readableText(store.textOf(id));
    return searchEntry<Found>({
      found: { kind: "item", scopeId, itemId: id },
      code: ownCode,
      // An item shown by its whole text, such as a domain rule, is found by it as a text.
      names: itemName == null || itemName === text ? foundBy : [itemName, ...foundBy],
      text,
      scope: name == null ? null : { name, linkedName },
    });
  });
}

/**
 * What the search goes through, as the page shows the project, now or in a
 * preview: each module by its name, then its items; what the page shows
 * first, then the rest in page order. It is made while it is read, each
 * scope's again only once what it says changes.
 */
function useSearchEntries(shownScopeId: string | null): readonly SearchEntry<Found>[] {
  const { modules, modulesEnabled, moduleStore } = useProject();
  const entries = useMemo(() => {
    const inPageOrder = scopeIdsInPageOrder(modules.map(({ id }) => id));
    const ids = [...inPageOrder.filter((id) => id === shownScopeId), ...inPageOrder.filter((id) => id !== shownScopeId)];
    const scopes = ids.map((id) =>
      computed((): SearchEntry<Found>[] => {
        const store = moduleStore(id);
        const name = scopeDisplayName({ modulesEnabled, modules }, id);
        const items = store == null ? [] : itemEntries(store, id, name, id === PRODUCT_LEVEL_ID ? PRODUCT_LEVEL_LINKED_NAME : (name ?? ""));
        return name == null || id === PRODUCT_LEVEL_ID ? items : [searchEntry<Found>({ found: { kind: "module", id, name }, code: null, names: [name], text: "", scope: null }), ...items];
      }),
    );
    return computed(() => scopes.flatMap((scope) => scope.get()));
  }, [modules, modulesEnabled, moduleStore, shownScopeId]);
  return entries.get();
}

/** A result: an item as the list of items to mention shows it, by its module's name too while the project has several modules, or a module by its name. */
const ResultRow = observer(function ResultRow({ found }: { found: Found }) {
  const { modules, moduleStore } = useProject();
  if (found.kind === "module") {
    return (
      <Stack direction="row" sx={{ alignItems: "baseline", gap: 1, minWidth: 0 }}>
        <Typography variant="body2" sx={{ fontWeight: 600, overflowWrap: "anywhere" }}>{found.name}</Typography>
        <Typography variant="caption" color="text.secondary">Module</Typography>
      </Stack>
    );
  }
  const { scopeId, itemId } = found;
  const store = moduleStore(scopeId);
  // Named from another scope, an item has its module's name before its code; the only module's items need none.
  const namedFrom = moduleStore(modules.length > 1 && scopeId !== PRODUCT_LEVEL_ID ? PRODUCT_LEVEL_ID : modules[0]!.id);
  if (store == null || namedFrom == null) return null;
  const code = namedFrom.itemNameOf(itemId);
  return (
    <InModule store={store} scopeId={scopeId} namedFrom={namedFrom}>
      {/* The chip shows an item without a name by its code already. */}
      <ItemOption itemId={itemId} code={code === namedFrom.shownNameOf(itemId) ? null : code} />
    </InModule>
  );
});

/** The results of a search, `text` being what was typed: the first of them, one highlighted, and how many more there are. */
interface Results {
  text: string;
  shown: readonly Found[];
  highlighted: number;
  more: number;
}

const rowId = (listId: string, index: number): string => `${listId}-${index}`;

/** The list under the field; it draws only once its results change, apart from the field. */
const ResultList = memo(function ResultList({ results: { shown, highlighted, more }, listId, onOpen }: { results: Results; listId: string; onOpen: (found: Found) => void }) {
  useEffect(() => {
    document.getElementById(rowId(listId, highlighted))?.scrollIntoView({ block: "nearest" });
  }, [shown, highlighted, listId]);
  if (shown.length === 0) {
    return (
      <Typography role="status" variant="body2" color="text.secondary" sx={{ px: 2, py: 1.5 }}>
        No results
      </Typography>
    );
  }
  return (
    <ItemPreviewProvider>
      <List dense role="listbox" id={listId} aria-label="Results">
        {shown.map((found, index) => (
          <ListItemButton
            key={keyOf(found)}
            id={rowId(listId, index)}
            role="option"
            tabIndex={-1}
            selected={index === highlighted}
            aria-selected={index === highlighted}
            // Heard before an item its text mentions, which would open that item instead.
            onClickCapture={(event) => {
              event.stopPropagation();
              onOpen(found);
            }}
          >
            <ResultRow found={found} />
          </ListItemButton>
        ))}
      </List>
      {more > 0 && (
        <Typography variant="caption" color="text.secondary" sx={{ display: "block", px: 2, pb: 1 }}>
          {more} more: type more to find them.
        </Typography>
      )}
    </ItemPreviewProvider>
  );
});

/** The search while it is open: its field, focused with its text selected, and what it finds under it. */
const OpenSearch = observer(function OpenSearch({
  text,
  onText,
  shownScopeId,
  onOpen,
  onClose,
}: {
  text: string;
  onText: (text: string) => void;
  shownScopeId: string | null;
  onOpen: (found: Found) => void;
  /** Closes the search; with `focusBack`, the focus goes back to what had it. */
  onClose: (focusBack: boolean) => void;
}) {
  const field = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  const entries = useSearchEntries(shownScopeId);
  const found = useMemo(() => search(text, entries), [text, entries]);
  const [highlight, setHighlight] = useState(0);
  const results = useMemo((): Results => {
    const shown = found.slice(0, SHOWN);
    return { text, shown, highlighted: Math.max(0, Math.min(highlight, shown.length - 1)), more: found.length - shown.length };
  }, [text, found, highlight]);
  const { shown, highlighted } = results;
  const listed = shown.length > 0;
  // The field shows a key at once, and the list follows as soon as it is drawn.
  const drawn = useDeferredValue(results);

  useLayoutEffect(() => {
    input.current?.focus({ preventScroll: true });
    input.current?.select();
  }, []);

  const onKeyDown = (event: KeyboardEvent) => {
    // The keys pressed here are the search's alone.
    event.stopPropagation();
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      onClose(true);
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (listed) setHighlight((highlighted + (event.key === "ArrowDown" ? 1 : -1) + shown.length) % shown.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (listed) onOpen(shown[highlighted]!);
    }
  };

  return (
    <>
      <TextField
        ref={field}
        inputRef={input}
        size="small"
        placeholder="Search"
        value={text}
        onChange={(event) => {
          onText(event.target.value);
          setHighlight(0);
        }}
        onKeyDown={onKeyDown}
        onBlur={() => {
          // Another window taking the focus leaves it on the field.
          if (document.activeElement !== input.current) onClose(false);
        }}
        slotProps={{
          input: { startAdornment: <InputAdornment position="start"><Search fontSize="small" /></InputAdornment> },
          htmlInput: {
            role: "combobox",
            "aria-label": "Search",
            "aria-autocomplete": "list",
            "aria-expanded": listed,
            autoComplete: "off",
            spellCheck: false,
            ...(listed ? { "aria-controls": listId, "aria-activedescendant": rowId(listId, highlighted) } : {}),
          },
        }}
        sx={{ flex: "0 1 360px", minWidth: 120 }}
      />
      <Popper open={text.trim() !== "" && drawn.text.trim() !== ""} anchorEl={() => field.current!} placement="bottom-end" sx={{ zIndex: (theme) => theme.zIndex.modal + 1 }}>
        {/* A press on the results leaves the focus in the field. */}
        <Paper elevation={8} onMouseDown={(event) => event.preventDefault()} sx={{ width: 560, maxWidth: "calc(100vw - 32px)", maxHeight: "min(70vh, 560px)", overflowY: "auto", mt: 0.5 }}>
          <ResultList results={drawn} listId={listId} onOpen={onOpen} />
        </Paper>
      </Popper>
    </>
  );
});

/**
 * Finds items of every module and of the product level, and modules by name,
 * from the top bar: its button, or its key, turns it into a field with what
 * it finds under it. An item opens in its module and register, in the preview
 * while the page shows one; a module as its card opens it. What was typed is
 * kept while the page is open, to go on from when it opens again.
 */
export default function ProjectSearch({ shownScopeId, onOpenModule }: { shownScopeId: string | null; onOpenModule: (id: string) => void }) {
  const { moduleStore } = useProject();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const button = useRef<HTMLButtonElement>(null);
  /** What had the focus as the search opened. */
  const opener = useRef<Element | null>(null);
  /** Whether the focus goes back to the opener once the search is closed. */
  const refocus = useRef(false);
  const openSearch = useCallback(() => {
    opener.current = document.activeElement;
    setOpen(true);
  }, []);
  const binding = useMemo<ShortcutBinding>(
    () => ({ id: "open-search", ...searchShortcut, when: (event) => !isEditableTarget(event.target) && !isOverlayTarget(event.target), action: openSearch }),
    [openSearch],
  );
  useShortcut(binding);
  useLayoutEffect(() => {
    if (open || !refocus.current) return;
    refocus.current = false;
    // The button itself was taken away while the search was open.
    const target = opener.current?.isConnected === false ? button.current : opener.current;
    if (target instanceof HTMLElement) target.focus({ preventScroll: true });
  }, [open]);
  const close = useCallback((focusBack: boolean) => {
    refocus.current = focusBack;
    setOpen(false);
  }, []);
  const openFound = useCallback(
    (found: Found) => {
      if (found.kind === "module") {
        // The module may be the one shown already.
        close(true);
        onOpenModule(found.id);
        return;
      }
      const register = moduleStore(found.scopeId)?.locate(found.itemId)?.register;
      if (register == null) return;
      close(false);
      requestPlace({ scopeId: found.scopeId, register, unitId: found.itemId });
    },
    [close, moduleStore, onOpenModule],
  );
  if (!open) {
    return (
      <ActionTooltip name="Search" shortcut={searchShortcut}>
        {/* A press leaves the focus where it is, for the search to give it back there. */}
        <IconButton ref={button} aria-label="Search" onMouseDown={(event) => event.preventDefault()} onClick={openSearch}>
          <Search />
        </IconButton>
      </ActionTooltip>
    );
  }
  return <OpenSearch text={text} onText={setText} shownScopeId={shownScopeId} onOpen={openFound} onClose={close} />;
}
