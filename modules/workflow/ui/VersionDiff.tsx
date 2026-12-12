"use client";

import { Box, Stack, Typography } from "@mui/material";

import { wordDiff } from "./wordDiff";
import type { FieldDefinition } from "../definition";
import { chosenItems, type FieldValue, type ItemVersion, recordsValue, recordValue, textsValue, textValue } from "../records";
import { markedDiff } from "./changeMarks";
import { useWorkflowView } from "./context";
import ItemChip, { useItemName } from "./ItemChip";
import WrittenText from "./WrittenText";

/** Two versions of a field that is not written text, as lines of text, word by word. */
function TextDiff({ before, after }: { before: string; after: string }) {
  return (
    <Typography variant="body2" component="div" sx={{ whiteSpace: "pre-wrap" }}>
      {wordDiff(before, after).map((hunk, index) => (
        <Box
          key={index}
          component="span"
          sx={
            hunk.kind === "insert"
              ? { bgcolor: "success.light", color: "success.contrastText" }
              : hunk.kind === "delete"
                ? { bgcolor: "error.light", color: "error.contrastText", textDecoration: "line-through" }
                : undefined
          }
        >
          {hunk.text}
        </Box>
      ))}
    </Typography>
  );
}

function LinkDiff({ label, before, after }: { label: string; before: readonly string[]; after: readonly string[] }) {
  const added = after.filter((id) => !before.includes(id));
  const removed = before.filter((id) => !after.includes(id));
  if (added.length === 0 && removed.length === 0) {
    return before.join() === after.join() ? null : <Typography variant="body2">{label}: reordered</Typography>;
  }
  return (
    <Stack direction="row" sx={{ alignItems: "center", gap: 0.5, flexWrap: "wrap" }}>
      <Typography variant="body2">{label}:</Typography>
      {added.length > 0 && <Typography variant="body2" sx={{ color: "success.main" }}>added</Typography>}
      {added.map((id) => <ItemChip key={id} itemId={id} />)}
      {removed.length > 0 && <Typography variant="body2" sx={{ color: "error.main" }}>removed</Typography>}
      {removed.map((id) => <ItemChip key={id} itemId={id} />)}
    </Stack>
  );
}

/** How a field's value names what it chooses: an item, or a module, by its id. */
interface ChosenNames {
  item: (id: string) => string;
  module: (id: string) => string;
}

/** A structured field's value as lines of text, each chosen item and module by name, so that two versions diff word by word. */
function fieldText(field: FieldDefinition, value: FieldValue, name: ChosenNames, indent = ""): string {
  const fieldsText = (fields: readonly FieldDefinition[], record: Record<string, FieldValue>, inner: string) =>
    fields
      .filter((nested) => {
        const nestedValue = record[nested.name] ?? null;
        return nestedValue != null && nestedValue !== false && !(Array.isArray(nestedValue) && nestedValue.length === 0);
      })
      .map((nested) => `${inner}${nested.label}: ${fieldText(nested, record[nested.name] ?? null, name, `${inner}  `).trimStart()}`)
      .join("\n");
  switch (field.type) {
    case "items":
      return chosenItems(value).map(name.item).join(", ");
    case "module":
      return name.module(textValue(value));
    case "texts":
      return textsValue(value).join(", ");
    case "flag":
      return value === true ? "yes" : "no";
    case "record": {
      const record = recordValue(value);
      return record == null ? "none" : `\n${fieldsText(field.fields, record, indent)}`;
    }
    case "one of": {
      const record = recordValue(value);
      const chosen = record == null ? undefined : field.alternatives.find((alternative) => record[alternative.name] != null);
      return chosen == null || record == null ? "none" : `${chosen.label}: ${fieldText(chosen, record[chosen.name] ?? null, name, indent)}`;
    }
    case "records":
      return recordsValue(value)
        .map((record, index) => `\n${indent}${field.entry} ${index + 1}\n${fieldsText(field.fields, record, `${indent}  `)}`)
        .join("");
    default:
      return textValue(value);
  }
}

/** How a version differs from an earlier one, by default the one its last signature covers: its scope, field by field, link by link, and whether it is removed. */
export default function VersionDiff({ kind, signed, current, caption = "Since the last signature" }: { kind: string; signed: ItemVersion; current: ItemVersion; caption?: string }) {
  const { workflow, module } = useWorkflowView();
  const itemName = useItemName();
  const name: ChosenNames = { item: itemName, module: module.moduleName };
  const scopeName = (id: string | null): string => (id == null ? null : module.project?.displayNameOf(id)) ?? "a scope no longer in the project";
  const changed = workflow
    .kind(kind)
    .fields.filter((field) => JSON.stringify(signed.content[field.name] ?? null) !== JSON.stringify(current.content[field.name] ?? null));
  return (
    <Stack spacing={0.5} sx={{ p: 1, borderRadius: 1, bgcolor: "action.hover" }}>
      <Typography variant="caption" color="text.secondary">
        {caption}
      </Typography>
      {signed.scope !== current.scope && (
        <Typography variant="body2">
          Moved from {scopeName(signed.scope)} to {scopeName(current.scope)}
        </Typography>
      )}
      {signed.removed !== current.removed && <Typography variant="body2">{current.removed ? "Removed" : "No longer removed"}</Typography>}
      {changed.map((field) =>
        field.type === "items" ? (
          <LinkDiff key={field.name} label={field.label} before={chosenItems(signed.content[field.name])} after={chosenItems(current.content[field.name])} />
        ) : (
          <Stack key={field.name} spacing={0.25}>
            <Typography variant="caption">{field.label}</Typography>
            {field.type === "text" ? (
              // A text field is written in Markdown, so the two versions show as it renders.
              <WrittenText text={markedDiff(textValue(signed.content[field.name] ?? null), textValue(current.content[field.name] ?? null))} lead={field.prefix} marksChanges />
            ) : (
              <TextDiff before={fieldText(field, signed.content[field.name] ?? null, name)} after={fieldText(field, current.content[field.name] ?? null, name)} />
            )}
          </Stack>
        ),
      )}
      <LinkDiff label="References" before={signed.references} after={current.references} />
      <LinkDiff label="Dependencies" before={signed.dependencies} after={current.dependencies} />
    </Stack>
  );
}
