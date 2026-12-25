"use client";

import { Box, List, ListItemButton, Paper, Popper, TextField, Typography } from "@mui/material";
import Document from "@tiptap/extension-document";
import Mention, { type MentionNodeAttrs } from "@tiptap/extension-mention";
import Paragraph from "@tiptap/extension-paragraph";
import Text from "@tiptap/extension-text";
import { UndoRedo } from "@tiptap/extensions";
import { Plugin } from "@tiptap/pm/state";
import { type Editor, EditorContent, Extension, type JSONContent, Node as EditorNode, NodeViewWrapper, ReactNodeViewRenderer, type ReactNodeViewProps, useEditor } from "@tiptap/react";
import type { SuggestionOptions, SuggestionProps } from "@tiptap/suggestion";
import { observer } from "mobx-react-lite";
import {
  type FocusEventHandler,
  forwardRef,
  type KeyboardEvent,
  type RefObject,
  useContext,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { notifyFailure } from "components/notices";
import { UserFacingError } from "lib/errors";

import type { MentionCandidate } from "../module";
import { NAME_FORM_LABELS, NAME_FORMS, NameForm, type NameForms } from "../nameForms";
import { fileMarkup, filesIn, FileType, mentionMarkup, mentionsIn, type NamedFile } from "../threads";
import { useNamingModule } from "./context";
import ItemChip, { ItemMention, ItemOption, useMentionName } from "./ItemChip";
import { messageFileOf, threadFilesContext } from "./threadFiles";
import ThreadImage from "./ThreadImage";
import ThreadTextFile from "./ThreadTextFile";
import UploadedFile from "./UploadedFile";

/** A message or an item's text being written, as its editor holds it: paragraphs of plain text, marked mentions and, in a message, files. */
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

const FILE = "file";

/** What a file in the editor holds: its type, the address it is kept at, and what it is called. */
type FileAttributes = Pick<NamedFile, "type" | "address" | "name">;

/** What a file node of a draft holds. */
function fileAttributesOf(node: { attrs?: Record<string, unknown> }): FileAttributes {
  return { type: node.attrs?.type === FileType.Image ? FileType.Image : FileType.Text, address: String(node.attrs?.address), name: String(node.attrs?.name) };
}

/**
 * The message a draft sends: its paragraphs as lines, plain text as typed,
 * each marked mention by the name `nameOf` gives its item, and the form of
 * its name it gives, and each file by its address.
 */
export function messageText(draft: MessageDraft | null, nameOf: (itemId: string) => string): string {
  return (draft?.content ?? [])
    .map(({ content = [] }) =>
      content
        .map((node) => {
          if (node.type === FILE) {
            const { type, address, name } = fileAttributesOf(node);
            return fileMarkup(type, name, address);
          }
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
 * mention in it a mention of its item, in the form it gives, and, in a
 * thread message, each file it names that file.
 */
export function draftOf(text: string, { inItemText }: { inItemText: boolean }): MessageDraft {
  const marked = (line: string) =>
    [
      ...mentionsIn(line).map(({ start, end, itemId, form }) => ({ start, end, node: { type: MENTION, attrs: { id: itemId, form } satisfies MentionAttributes } })),
      ...(inItemText ? [] : filesIn(line)).map(({ start, end, type, address, name }) => ({ start, end, node: { type: FILE, attrs: { type, address, name } satisfies FileAttributes } })),
    ].sort((left, right) => left.start - right.start);
  return {
    type: "doc",
    content: text.split("\n").map((line) => {
      const content: JSONContent[] = [];
      let last = 0;
      for (const { start, end, node } of marked(line)) {
        if (start > last) content.push({ type: "text", text: line.slice(last, start) });
        content.push(node);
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

/** The names an item goes by as a mention shows it: the name it is shown by, and each form of its name. */
function shownNames({ name, nameForms }: MentionCandidate): string[] {
  return [...(name == null ? [] : [name]), ...(nameForms == null ? [] : Object.values(nameForms))];
}

/**
 * The item typed in full, by its code as the list writes it or a name a
 * marked mention of it shows, in any form of the name, or, without a "#", by
 * its code in its own module: the one item that has it or, when several
 * have it, the one of them of the text's own module; null when none of them
 * or more than one of them is. `typedInFull` is false when no item has it.
 */
export function itemTypedInFull(search: Omit<MentionSearch, "start">, items: readonly MentionCandidate[]): { typedInFull: boolean; id: string | null } {
  const same = (text: string) => (search.hash ? text.toLowerCase() === search.typed.toLowerCase() : text === search.typed);
  const having = items.filter((item) => same(item.code) || (!search.hash && same(item.ownCode)) || shownNames(item).some(same));
  if (having.length === 0) return { typedInFull: false, id: null };
  if (having.length === 1) return { typedInFull: true, id: having[0]!.id };
  const own = having.filter(({ ownModule }) => ownModule);
  return { typedInFull: true, id: own.length === 1 ? own[0]!.id : null };
}

/**
 * The form of an item's name typed in full, in its case, when it is one
 * form's alone: the form the mention then gives without asking. Null when
 * no form or more than one is written so, as "Sheep" in both numbers.
 */
export function formTypedInFull(forms: NameForms, typed: string): NameForm | null {
  const written = NAME_FORMS.filter((form) => forms[form] === typed);
  return written.length === 1 ? written[0]! : null;
}

/**
 * The form the list of forms highlights first, as what is typed suggests
 * it: the form written as typed, else the first that starts with it in its
 * case, else the first written as typed in any case; else, by the case of the
 * first letter typed, the capitalized or the lowercase singular.
 */
export function formSuggested(forms: NameForms, typed: string): NameForm {
  const first = typed.charAt(0);
  return (
    NAME_FORMS.find((form) => forms[form] === typed) ??
    NAME_FORMS.find((form) => typed !== "" && forms[form].startsWith(typed)) ??
    NAME_FORMS.find((form) => forms[form].toLowerCase() === typed.toLowerCase()) ??
    (first !== first.toLowerCase() ? NameForm.CapitalizedSingular : NameForm.LowercaseSingular)
  );
}

/** The list a suggestion opened: what is typed, where, and how to accept an item, in a form of its name or none, for it. */
interface OpenList {
  from: number;
  typed: string;
  hash: boolean;
  accept: (id: string, form: NameForm | null) => void;
}

/** What the editor's suggestions ask of the field, as it renders now. */
interface ListControls {
  items: () => readonly MentionCandidate[];
  inItemText: boolean;
  /** Whether the text stays as it is for now. */
  fixed: boolean;
  nameOf: (itemId: string) => string;
  keyDown: (event: globalThis.KeyboardEvent) => boolean;
  /** Takes Esc while the list shows the forms of an item's name, going back to the items; false otherwise. */
  escape: () => boolean;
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
  const attributes = (id: string, form: NameForm | null): MentionAttributes => ({ id, form });
  const show = (props: SuggestionProps<MentionCandidate, MentionNodeAttrs>) =>
    showList({ from: props.range.from, typed: props.query, hash, accept: (id, form) => props.command(attributes(id, form)) });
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

/** How tall an image shows in the message being written. */
const WRITTEN_IMAGE_HEIGHT = 64;

function FileView({ node, editor }: ReactNodeViewProps) {
  const { type, address, name } = fileAttributesOf(node);
  const isImage = type === FileType.Image;
  return (
    <NodeViewWrapper as="span">
      <UploadedFile address={address} name={name} retryBeside={!isImage} onRetry={() => editor.commands.focus()}>
        {isImage ? <ThreadImage address={address} name={name} height={WRITTEN_IMAGE_HEIGHT} opens={false} /> : <ThreadTextFile address={address} name={name} opens={false} />}
      </UploadedFile>
    </NodeViewWrapper>
  );
}

/** A file in a thread message being written, copied within messages as the file it is. */
const MessageFileNode = EditorNode.create({
  name: FILE,
  group: "inline",
  inline: true,
  atom: true,
  addAttributes: () => ({
    type: { default: FileType.Text, parseHTML: (element) => element.getAttribute("data-file-type"), renderHTML: ({ type }) => ({ "data-file-type": String(type) }) },
    address: { default: "", parseHTML: (element) => element.getAttribute("data-file"), renderHTML: ({ address }) => ({ "data-file": String(address) }) },
    name: { default: "", parseHTML: (element) => element.textContent, renderHTML: () => ({}) },
  }),
  parseHTML: () => [{ tag: "span[data-file]" }],
  renderHTML: ({ node, HTMLAttributes }) => ["span", HTMLAttributes, String(node.attrs.name)],
  renderText: ({ node }) => String(node.attrs.name),
  addNodeView: () => ReactNodeViewRenderer(FileView),
});

/** Whether a drag or a paste brings files. */
const bringsFiles = (data: DataTransfer | null): data is DataTransfer => data?.types.includes("Files") === true;

/**
 * The files a paste brings, such as a screenshot or a file copied: none
 * when it brings words with their formatting too, as an office program
 * copies a picture of the words beside them.
 */
function pastedFiles(data: DataTransfer | null): File[] {
  return !bringsFiles(data) || (data.types.includes("text/html") && data.types.includes("text/plain")) ? [] : [...data.files];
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
 * any module, in an item's text only those it may mention. What follows the
 * "#" narrows it to the items whose code or name holds it. Typing in full
 * without a "#" an item's code, in a thread message, as the list writes it or
 * as its own module does, or a name an item is found by, in an item's text,
 * opens it too. The list names items as the page around the field does. The item whose code or name is
 * typed in full is highlighted; when several have it, the one of the text's
 * own module, and none when none or more than one of them is. ↑ and ↓ move
 * the highlight, Enter or Tab accepts it and Esc closes the list; clicking an
 * item accepts it. Accepting an item whose kind gives its name forms shows
 * the forms in its place, the one what is typed suggests highlighted, to be
 * chosen the same way, Esc going back to the items; unless one form alone is
 * typed in full, which is taken at once. Accepting replaces the typed text,
 * and its "#", with a marked mention of the item, in the form chosen.
 *
 * With `dropArea`, the message takes images and text files: one pasted into it, or dropped
 * anywhere in that area, goes where the caret is.
 */
const MentionField = observer(function MentionField({
  label,
  helperText = 'Type "#" to mention an item.',
  prefix,
  itemText = null,
  autoFocus = false,
  maxHeight,
  dropArea,
  fixed = false,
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
  /** For a thread message: where a file can be dropped to go into it, the field included, such as the thread it is written in. */
  dropArea?: RefObject<HTMLElement | null>;
  /** Whether the text stays as it is for now, such as while it is being sent; the field keeps the focus. */
  fixed?: boolean;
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
  const [formsOf, setFormsOf] = useState<{ search: string; id: string } | null>(null);
  const files = useContext(threadFilesContext);
  /** Attaches files to the message. */
  const attach = useRef<(added: readonly File[]) => Promise<void>>(async () => {});
  const [draggedOver, setDraggedOver] = useState(false);
  const [extensions] = useState(() => [
    // Esc while the list shows an item's forms goes back to the items, before the suggestion closes the list.
    Extension.create({ name: "formsEscape", priority: 1000, addKeyboardShortcuts: () => ({ Escape: () => controls.current?.escape() ?? false }) }),
    // The text only changes while it may, however the change is made.
    Extension.create({
      name: "fixedText",
      addProseMirrorPlugins: () => [new Plugin({ filterTransaction: (transaction) => !transaction.docChanged || controls.current?.fixed !== true })],
    }),
    Document,
    Paragraph.extend({ addKeyboardShortcuts: () => ({ "Shift-Enter": ({ editor }) => editor.commands.splitBlock() }) }),
    Text,
    UndoRedo,
    ...(itemText == null ? [MessageFileNode] : []),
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
  const typedInFull = list == null ? { typedInFull: false, id: null } : itemTypedInFull(list, matches);
  // The item typed in full shows first, so it is never left out of the items shown.
  const shown = (typedInFull.id == null ? matches : [...matches.filter(({ id }) => id === typedInFull.id), ...matches.filter(({ id }) => id !== typedInFull.id)]).slice(0, SHOWN);
  const searchKey = list == null ? "" : `${list.from}:${list.typed}`;
  // The item whose form is being chosen, while the search that found it lasts.
  const choosing = formsOf != null && formsOf.search === searchKey ? (matches.find(({ id }) => id === formsOf.id) ?? null) : null;
  const choosingForms = choosing?.nameForms ?? null;
  const rowCount = choosingForms != null ? NAME_FORMS.length : shown.length;
  const stepKey = choosingForms != null ? `${searchKey} forms` : searchKey;
  const initial =
    choosingForms != null
      ? NAME_FORMS.indexOf(formSuggested(choosingForms, list?.typed ?? ""))
      : !typedInFull.typedInFull
        ? 0
        : typedInFull.id == null
          ? -1
          : shown.findIndex(({ id }) => id === typedInFull.id);
  const highlighted = highlight?.search === stepKey ? highlight.index : initial;
  const open = focused && rowCount > 0;

  /** Accepts an item: at once where its kind gives no name forms or one form is typed in full, else by showing its forms to choose from. */
  const acceptItem = (item: MentionCandidate) => {
    if (list == null) return;
    if (item.nameForms == null) return list.accept(item.id, null);
    const typed = formTypedInFull(item.nameForms, list.typed);
    if (typed != null) return list.accept(item.id, typed);
    setFormsOf({ search: searchKey, id: item.id });
  };
  const acceptRow = (index: number) => {
    if (choosing != null) list?.accept(choosing.id, NAME_FORMS[index]!);
    else acceptItem(shown[index]!);
  };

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
        "aria-readonly": String(fixed),
        ...(open ? { "aria-controls": listId } : {}),
        ...(open && highlighted >= 0 ? { "aria-activedescendant": `${listId}-${highlighted}` } : {}),
      },
      handlePaste: (_view, event) => {
        const pasted = dropArea == null ? [] : pastedFiles(event.clipboardData);
        if (pasted.length === 0) return false;
        void attach.current(pasted);
        return true;
      },
      // Files dropped on the editor are the drop area's, as anywhere else in it.
      handleDrop: (_view, event) => dropArea != null && bringsFiles(event.dataTransfer),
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
      setHighlight({ search: stepKey, index: (from + step + rowCount) % rowCount });
      return true;
    }
    const plain = !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;
    if ((event.key === "Enter" || event.key === "Tab") && plain && highlighted >= 0) {
      acceptRow(highlighted);
      return true;
    }
    return false;
  };

  const escape = (): boolean => {
    if (!open || choosing == null) return false;
    setFormsOf(null);
    return true;
  };

  useLayoutEffect(() => {
    controls.current = { items: () => candidates, inItemText: itemText != null, fixed, nameOf, keyDown, escape };
    attach.current = async (added) => {
      for (const file of added) {
        try {
          const { type, name, bytes } = await messageFileOf(file);
          if (files == null) return;
          const attrs: FileAttributes = { type, address: await files.add(bytes), name };
          if (editor == null || editor.isDestroyed) return;
          if (controls.current?.fixed === true) throw new UserFacingError(`“${file.name}” was not added, as the message is being sent. Add it to the next one.`);
          editor.chain().focus().insertContent({ type: FILE, attrs }).run();
        } catch (error) {
          notifyFailure(error, `“${file.name}” could not be attached.`);
        }
      }
    };
  });

  useEffect(() => {
    const area = dropArea?.current;
    if (area == null) return;
    const over = (event: DragEvent) => {
      if (!bringsFiles(event.dataTransfer)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
      setDraggedOver(true);
    };
    const leave = (event: DragEvent) => {
      if (!(event.relatedTarget instanceof Node && area.contains(event.relatedTarget))) setDraggedOver(false);
    };
    const drop = (event: DragEvent) => {
      setDraggedOver(false);
      if (!bringsFiles(event.dataTransfer)) return;
      event.preventDefault();
      void attach.current([...event.dataTransfer.files]);
    };
    area.addEventListener("dragover", over);
    area.addEventListener("dragleave", leave);
    area.addEventListener("drop", drop);
    return () => {
      area.removeEventListener("dragover", over);
      area.removeEventListener("dragleave", leave);
      area.removeEventListener("drop", drop);
    };
  }, [dropArea]);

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
        sx={{
          borderRadius: 1,
          opacity: fixed ? 0.7 : 1,
          transition: "opacity 200ms",
          ...(draggedOver ? { outline: "2px dashed", outlineColor: "primary.main", outlineOffset: 2 } : {}),
          "& .ProseMirror": { minHeight: "2.875em", outline: "none", ...(maxHeight == null ? {} : { maxHeight, overflowY: "auto" }) },
          "& .ProseMirror p": { m: 0 },
          "& .ProseMirror-selectednode img": { boxShadow: (theme) => `0 0 0 2px ${theme.vars.palette.primary.main}` },
        }}
      />
      <Popper open={open} anchorEl={field.current} placement="top-start" sx={{ zIndex: (theme) => theme.zIndex.modal + 1 }}>
        <Paper elevation={8} sx={{ width: 440, maxWidth: "calc(100vw - 32px)", maxHeight: 320, overflowY: "auto" }}>
          {choosing != null && choosingForms != null ? (
            <>
              <Box sx={{ px: 2, pt: 1 }}>
                <ItemChip itemId={choosing.id} opens={false} />
              </Box>
              <List dense role="listbox" id={listId} aria-label="Forms of its name">
                {NAME_FORMS.map((form, index) => (
                  <ListItemButton
                    key={form}
                    id={`${listId}-${index}`}
                    role="option"
                    tabIndex={-1}
                    selected={index === highlighted}
                    aria-selected={index === highlighted}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => acceptRow(index)}
                  >
                    <Typography variant="body2">
                      <Box component="span" sx={{ fontWeight: 600 }}>{choosingForms[form]}</Box>{" "}
                      <Typography component="span" variant="caption" color="text.secondary">{NAME_FORM_LABELS[form]}</Typography>
                    </Typography>
                  </ListItemButton>
                ))}
              </List>
            </>
          ) : (
            <List dense role="listbox" id={listId} aria-label="Items to mention">
              {shown.map((item, index) => (
                <ListItemButton
                  key={item.id}
                  id={`${listId}-${index}`}
                  role="option"
                  tabIndex={-1}
                  selected={index === highlighted}
                  aria-selected={index === highlighted}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => acceptRow(index)}
                >
                  {/* The chip shows an item without a name by its code already. */}
                  <ItemOption itemId={item.id} code={item.name == null ? null : item.code} />
                </ListItemButton>
              ))}
            </List>
          )}
          {choosing == null && matches.length > SHOWN && (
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
  const [written, setWritten] = useState(() => ({ text: value, draft: draftOf(value, { inItemText: true }) }));
  if (written.text !== value) setWritten({ text: value, draft: draftOf(value, { inItemText: true }) });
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
