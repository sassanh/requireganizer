"use client";

import { Box, List, ListItemButton, Paper, Popper, TextField, Typography } from "@mui/material";
import Document from "@tiptap/extension-document";
import Mention, { type MentionNodeAttrs } from "@tiptap/extension-mention";
import Paragraph from "@tiptap/extension-paragraph";
import Text from "@tiptap/extension-text";
import { UndoRedo } from "@tiptap/extensions";
import { type Editor, EditorContent, type JSONContent, NodeViewWrapper, ReactNodeViewRenderer, type ReactNodeViewProps, useEditor } from "@tiptap/react";
import type { SuggestionOptions, SuggestionProps } from "@tiptap/suggestion";
import { observer } from "mobx-react-lite";
import {
  type FocusEventHandler,
  forwardRef,
  type KeyboardEvent,
  type RefObject,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { type MentionCandidate, mentionCandidateKey } from "../module";
import { mentionMarkup, mentionsIn } from "../threads";
import { useNamingModule } from "./context";
import { ItemMention, ItemOption, useMentionName } from "./ItemChip";

/** A message or an item's text being written, as its editor holds it: paragraphs of plain text and marked mentions. */
export type MessageDraft = JSONContent;

const MENTION = "mention";

/** How a marked mention counts in the text before the caret: one character that joins no code. */
const MENTION_CHARACTER = "￼";

/** What a marked mention in the editor holds: its item, and the form of the item's name it gives, null for none. */
interface MentionAttributes {
  id: string;
  form: string | null;
}

/** What a mention node of a draft holds. */
function attributesOf(node: { attrs?: Record<string, unknown> }): MentionAttributes {
  const form = node.attrs?.form;
  return { id: String(node.attrs?.id), form: typeof form === "string" ? form : null };
}

/**
 * The message a draft sends: its paragraphs as lines, plain text as typed,
 * each marked mention by the name `nameOf` gives its item, and the form of
 * its name it gives.
 */
export function messageText(draft: MessageDraft | null, nameOf: (itemId: string) => string): string {
  return (draft?.content ?? [])
    .map(({ content = [] }) =>
      content
        .map((node) => {
          if (node.type !== MENTION) return node.text ?? "";
          const { id, form } = attributesOf(node);
          return mentionMarkup(nameOf(id), id, form);
        })
        .join(""),
    )
    .join("\n");
}

/**
 * The draft of a text as it is kept: each line a paragraph, each marked
 * mention in it a mention of its item, in the form it gives.
 */
export function draftOf(text: string): MessageDraft {
  return {
    type: "doc",
    content: text.split("\n").map((line) => {
      const content: JSONContent[] = [];
      let last = 0;
      for (const { start, end, itemId, form } of mentionsIn(line)) {
        if (start > last) content.push({ type: "text", text: line.slice(last, start) });
        content.push({ type: MENTION, attrs: { id: itemId, form } satisfies MentionAttributes });
        last = end;
      }
      if (last < line.length) content.push({ type: "text", text: line.slice(last) });
      return { type: "paragraph", ...(content.length === 0 ? {} : { content }) };
    }),
  };
}

/** The text typed to find an item to mention: where it starts, with its "#" when it has one, and what is typed after the "#". */
interface MentionSearch {
  start: number;
  typed: string;
  hash: boolean;
}

/** How many items the list shows at once; typing more narrows it. */
const SHOWN = 50;

/** Whether a "#", a code or a name may start after this character: at the start, or after anything that does not join it to a word, a code or a mention. */
function startsAfter(character: string | undefined): boolean {
  return character == null || !/[\p{L}\p{N}_\-/[\]#]/u.test(character);
}

/** Every text an item is found by: its code, as the list writes it, its name and the names it is found by. */
function foundTexts({ code, name, foundBy }: MentionCandidate): string[] {
  return [code, ...(name == null ? [] : [name]), ...foundBy];
}

/** The items the text typed to find one names: those whose code or a name holds it, after a "#" in any case. */
function matchesOf(search: Omit<MentionSearch, "start">, items: readonly MentionCandidate[]): MentionCandidate[] {
  if (!search.hash) return items.filter((item) => foundTexts(item).some((text) => text.includes(search.typed)));
  const typed = search.typed.toLowerCase();
  return items.filter((item) => foundTexts(item).some((text) => text.toLowerCase().includes(typed)));
}

/**
 * What typed in full without a "#" opens the list: in a thread message an
 * item's full code, or its code in its own module, as "REQ-50" for another
 * module's REQ-50, whether or not the text's own module has one; and in an
 * item's text in full a name the item is found by.
 */
function typedInFullWithoutHash(item: MentionCandidate, inItemText: boolean): readonly string[] {
  return inItemText ? item.foundBy : item.ownCode === item.code ? [item.code] : [item.code, item.ownCode];
}

/**
 * The search a paragraph's text before the caret makes: from its last "#"
 * while some item's code or name holds what follows it, or else what opens
 * the list typed in full without a "#", the longest the text ends with.
 */
export function searchAt(before: string, items: readonly MentionCandidate[], inItemText: boolean): MentionSearch | null {
  const hash = before.lastIndexOf("#");
  if (hash >= 0 && startsAfter(before[hash - 1])) {
    const search = { start: hash, typed: before.slice(hash + 1), hash: true };
    if (matchesOf(search, items).length > 0) return search;
  }
  let full: string | null = null;
  for (const item of items) {
    for (const text of typedInFullWithoutHash(item, inItemText)) {
      if (before.endsWith(text) && startsAfter(before[before.length - text.length - 1]) && (full == null || text.length > full.length)) full = text;
    }
  }
  return full == null ? null : { start: before.length - full.length, typed: full, hash: false };
}

/**
 * The candidate typed in full, by its code as the list writes it or its name
 * as a marked mention of it shows it, after a "#" in any case, or, without a
 * "#", by its code in its own module: by its key, the one candidate that has
 * it or, when several have it, the one of them that has it in the case
 * typed, as "loans" rather than "Loans", then the one of them of the text's
 * own module; null when none of them or more than one of them is, as for two
 * forms of an item's name written alike. `typedInFull` is false when no
 * candidate has it.
 */
export function itemTypedInFull(search: Omit<MentionSearch, "start">, items: readonly MentionCandidate[]): { typedInFull: boolean; key: string | null } {
  const inCase = (text: string) => text === search.typed;
  const having = (same: (text: string) => boolean) => items.filter(({ code, ownCode, name }) => same(code) || (!search.hash && same(ownCode)) || (name != null && same(name)));
  const found = search.hash ? having((text) => text.toLowerCase() === search.typed.toLowerCase()) : having(inCase);
  if (found.length === 0) return { typedInFull: false, key: null };
  const typedInCase = found.length > 1 && search.hash ? having(inCase) : [];
  const narrowed = typedInCase.length > 0 ? typedInCase : found;
  if (narrowed.length === 1) return { typedInFull: true, key: mentionCandidateKey(narrowed[0]!) };
  const own = narrowed.filter(({ ownModule }) => ownModule);
  return { typedInFull: true, key: own.length === 1 ? mentionCandidateKey(own[0]!) : null };
}

/** The list a suggestion opened: what is typed, where, and how to accept an item for it. */
interface OpenList {
  from: number;
  typed: string;
  hash: boolean;
  accept: (item: MentionCandidate) => void;
}

/** What the editor's suggestions ask of the field, as it renders now. */
interface ListControls {
  items: () => readonly MentionCandidate[];
  inItemText: boolean;
  nameOf: (itemId: string) => string;
  keyDown: (event: globalThis.KeyboardEvent) => boolean;
}

/**
 * One suggestion of the mention node: the "#" search, or what opens the list
 * typed in full without a "#". Both read the one search the text before the
 * caret makes, so at most one is open.
 */
function suggestion(
  hash: boolean,
  controls: RefObject<ListControls | null>,
  showList: (list: OpenList | null) => void,
): Omit<SuggestionOptions<MentionCandidate, MentionNodeAttrs>, "editor"> {
  // The mention node holds a form beside the attributes it is typed with.
  const attributes = ({ id, form }: MentionCandidate): MentionAttributes => ({ id, form });
  const show = (props: SuggestionProps<MentionCandidate, MentionNodeAttrs>) =>
    showList({ from: props.range.from, typed: props.query, hash, accept: (candidate) => props.command(attributes(candidate)) });
  return {
    char: "#",
    findSuggestionMatch: ({ $position }) => {
      const before = $position.parent.textBetween(0, $position.parentOffset, undefined, MENTION_CHARACTER);
      const search = searchAt(before, controls.current?.items() ?? [], controls.current?.inItemText ?? false);
      if (search == null || search.hash !== hash) return null;
      return { range: { from: $position.start() + search.start, to: $position.pos }, query: search.typed, text: before.slice(search.start) };
    },
    command: ({ editor, range, props }) => {
      editor.chain().focus().insertContentAt(range, { type: MENTION, attrs: props }).run();
    },
    render: () => ({
      onStart: show,
      onUpdate: show,
      onExit: () => showList(null),
      onKeyDown: ({ event }) => controls.current?.keyDown(event) ?? false,
    }),
  };
}

/** A marked mention in the editor, shown as a posted message shows it. */
function MentionView({ node }: ReactNodeViewProps) {
  const { id, form } = attributesOf(node);
  return (
    <NodeViewWrapper as="span">
      <ItemMention itemId={id} form={form} opens={false} />
    </NodeViewWrapper>
  );
}

/** The editor as a text field's input sees it: it takes the focus, and holds the message text. */
interface FieldInput {
  focus: () => void;
  value: string;
}

/**
 * The editor in the place of a text field's input, so the field keeps its
 * outline, label and focus. A `prefix`, such as "The system must", is set
 * over the start of the first line, which indents by its width, so the two
 * read as one sentence and the text wraps under the prefix.
 */
const EditorInput = forwardRef<
  FieldInput,
  { editor?: Editor | null; prefix?: string; value?: unknown; className?: string; onFocus?: FocusEventHandler; onBlur?: FocusEventHandler }
>(function EditorInput({ editor = null, prefix, value, className, onFocus, onBlur }, ref) {
  useImperativeHandle(ref, () => ({ focus: () => editor?.commands.focus(), value: typeof value === "string" ? value : "" }), [editor, value]);
  const [prefixWidth, setPrefixWidth] = useState(0);
  return (
    <div className={className} onFocus={onFocus} onBlur={onBlur}>
      <Box sx={{ position: "relative", "& .ProseMirror > p:first-of-type": { textIndent: prefix == null || prefixWidth === 0 ? undefined : `${prefixWidth + 4}px` } }}>
        {prefix != null && (
          <Box
            component="span"
            ref={(element: HTMLSpanElement | null) => {
              if (element != null && element.offsetWidth !== prefixWidth) setPrefixWidth(element.offsetWidth);
            }}
            sx={{ position: "absolute", top: 0, left: 0, color: "text.secondary", fontWeight: 600, pointerEvents: "none" }}
          >
            {prefix}
          </Box>
        )}
        <EditorContent editor={editor} />
      </Box>
    </div>
  );
});

/**
 * A thread message, or with `itemText` an item's text, being written: plain
 * text, and marked mentions shown as their items' names. Typing "#"
 * opens the list of items for marked mentions: in a thread message items of
 * any module, in an item's text only those it may mention; an item whose
 * kind gives its name forms once in each form. What follows the
 * "#" narrows it to the items whose code or name holds it. Typing in full
 * without a "#" an item's code, in a thread message, as the list writes it or
 * as its own module does, or a name an item is found by, in an item's text,
 * opens it too. The list names items as the page around the field does. The item whose code or name is
 * typed in full is highlighted; when several have it, the one of the text's
 * own module, and none when none or more than one of them is. ↑ and ↓ move
 * the highlight, Enter or Tab accepts it and Esc closes the list; clicking an
 * item accepts it. Accepting replaces the typed text, and its "#", with a
 * marked mention of the item.
 */
const MentionField = observer(function MentionField({
  label,
  helperText = 'Type "#" to mention an item.',
  prefix,
  itemText = null,
  autoFocus = false,
  maxHeight,
  value,
  onChange,
  onKeyDown,
}: {
  label: string;
  helperText?: string;
  /** Words shown in front of the text, which the text does not repeat. */
  prefix?: string;
  /** The item whose text this is, by its register and id, null for a new one; null for a thread message. */
  itemText?: { register: string; itemId: string | null } | null;
  autoFocus?: boolean;
  /** How tall the text grows before it scrolls inside the field, such as "30vh"; no limit when left out. */
  maxHeight?: string;
  value: MessageDraft | null;
  onChange: (value: MessageDraft) => void;
  onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
}) {
  // The list names items as the page around it does; the message is sent naming them as the thread's own module does.
  const naming = useNamingModule();
  const nameOf = useMentionName();
  const candidates = itemText == null ? naming.messageMentionCandidates : naming.itemTextMentionCandidates(itemText.register, itemText.itemId);
  const fieldId = useId();
  const listId = useId();
  const field = useRef<HTMLDivElement>(null);
  const controls = useRef<ListControls | null>(null);
  /** The draft this field last gave: any other value is set from outside, such as cleared once sent. */
  const given = useRef(value);
  const [list, setList] = useState<OpenList | null>(null);
  const [focused, setFocused] = useState(false);
  const [highlight, setHighlight] = useState<{ search: string; index: number } | null>(null);
  const [extensions] = useState(() => [
    Document,
    Paragraph.extend({ addKeyboardShortcuts: () => ({ "Shift-Enter": ({ editor }) => editor.commands.splitBlock() }) }),
    Text,
    UndoRedo,
    Mention.extend({
      addNodeView: () => ReactNodeViewRenderer(MentionView),
      addAttributes() {
        return { ...this.parent?.(), form: { default: null } };
      },
    }).configure({
      deleteTriggerWithBackspace: true,
      renderText: ({ node }) => controls.current?.nameOf(String(node.attrs.id)) ?? "",
      renderHTML: ({ options, node }) => ["span", options.HTMLAttributes, controls.current?.nameOf(String(node.attrs.id)) ?? ""],
      suggestions: [suggestion(true, controls, setList), suggestion(false, controls, setList)],
    }),
  ]);

  const matches = list == null ? [] : matchesOf(list, candidates);
  const open = focused && matches.length > 0;
  const typedInFull = list == null ? { typedInFull: false, key: null } : itemTypedInFull(list, matches);
  const isTyped = (candidate: MentionCandidate) => mentionCandidateKey(candidate) === typedInFull.key;
  // The candidate typed in full shows first, so it is never left out of those shown.
  const shown = (typedInFull.key == null ? matches : [...matches.filter(isTyped), ...matches.filter((candidate) => !isTyped(candidate))]).slice(0, SHOWN);
  const searchKey = list == null ? "" : `${list.from}:${list.typed}`;
  const initial = !typedInFull.typedInFull ? 0 : typedInFull.key == null ? -1 : shown.findIndex(isTyped);
  const highlighted = highlight?.search === searchKey ? highlight.index : initial;

  const editor = useEditor({
    extensions,
    content: value,
    immediatelyRender: false,
    autofocus: autoFocus ? "end" : false,
    editorProps: {
      attributes: {
        role: "combobox",
        "aria-multiline": "true",
        "aria-labelledby": `${fieldId}-label`,
        "aria-autocomplete": "list",
        "aria-expanded": String(open),
        ...(open ? { "aria-controls": listId } : {}),
        ...(open && highlighted >= 0 ? { "aria-activedescendant": `${listId}-${highlighted}` } : {}),
      },
    },
    onFocus: () => setFocused(true),
    onBlur: () => setFocused(false),
    onUpdate: ({ editor: updated }) => {
      const draft = updated.getJSON();
      given.current = draft;
      onChange(draft);
    },
  });

  const keyDown = (event: globalThis.KeyboardEvent): boolean => {
    if (!open || list == null) return false;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const step = event.key === "ArrowDown" ? 1 : -1;
      const from = highlighted >= 0 ? highlighted : step === 1 ? -1 : 0;
      setHighlight({ search: searchKey, index: (from + step + shown.length) % shown.length });
      return true;
    }
    const plain = !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;
    if ((event.key === "Enter" || event.key === "Tab") && plain && highlighted >= 0) {
      list.accept(shown[highlighted]!);
      return true;
    }
    return false;
  };

  useLayoutEffect(() => {
    controls.current = { items: () => candidates, inItemText: itemText != null, nameOf, keyDown };
  });

  useEffect(() => {
    if (editor == null || value === given.current) return;
    given.current = value;
    editor.commands.setContent(value, { emitUpdate: false });
  }, [editor, value]);

  useEffect(() => {
    if (open) document.getElementById(`${listId}-${highlighted}`)?.scrollIntoView({ block: "nearest" });
  }, [open, highlighted, listId]);

  return (
    <>
      <TextField
        ref={field}
        id={fieldId}
        label={label}
        helperText={helperText}
        size="small"
        multiline
        value={messageText(value, nameOf)}
        // A key the editor or its list took is not the field's: Esc that closes the list leaves the thread open.
        onKeyDown={(event) => {
          if (!event.defaultPrevented) onKeyDown?.(event);
        }}
        slotProps={{ input: { inputComponent: EditorInput }, htmlInput: { editor, prefix } }}
        sx={{ "& .ProseMirror": { minHeight: "2.875em", outline: "none", ...(maxHeight == null ? {} : { maxHeight, overflowY: "auto" }) }, "& .ProseMirror p": { m: 0 } }}
      />
      <Popper open={open} anchorEl={field.current} placement="top-start" sx={{ zIndex: (theme) => theme.zIndex.modal + 1 }}>
        <Paper elevation={8} sx={{ width: 440, maxWidth: "calc(100vw - 32px)", maxHeight: 320, overflowY: "auto" }}>
          <List dense role="listbox" id={listId} aria-label="Items to mention">
            {shown.map((item, index) => (
              <ListItemButton
                key={mentionCandidateKey(item)}
                id={`${listId}-${index}`}
                role="option"
                tabIndex={-1}
                selected={index === highlighted}
                aria-selected={index === highlighted}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => list?.accept(item)}
              >
                <ItemOption itemId={item.id} form={item.form} />
              </ListItemButton>
            ))}
          </List>
          {matches.length > SHOWN && (
            <Typography variant="caption" color="text.secondary" sx={{ display: "block", px: 2, pb: 1 }}>
              {matches.length - SHOWN} more: type more to find them.
            </Typography>
          )}
        </Paper>
      </Popper>
    </>
  );
});

/**
 * An item's text being written, as a text field of the item editor holds
 * it: the text it keeps, each marked mention by its item's id and form
 * alone, as `MentionField` writes it. A text set from outside, such as one
 * the editor fills from another field, replaces what is written.
 */
export function MentionTextField({
  value,
  onChange,
  ...field
}: {
  label: string;
  helperText?: string;
  prefix?: string;
  itemText: { register: string; itemId: string | null };
  autoFocus?: boolean;
  value: string;
  onChange: (value: string) => void;
}) {
  const [written, setWritten] = useState(() => ({ text: value, draft: draftOf(value) }));
  if (written.text !== value) setWritten({ text: value, draft: draftOf(value) });
  return (
    <MentionField
      {...field}
      value={written.draft}
      onChange={(changed) => {
        const text = messageText(changed, () => "");
        setWritten({ text, draft: changed });
        onChange(text);
      }}
    />
  );
}

export default MentionField;
