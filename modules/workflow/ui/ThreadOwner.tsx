"use client";

import { Chip } from "@mui/material";
import { observer } from "mobx-react-lite";

import { capitalized } from "utilities";

import type { Thread } from "../threads";
import { parseUnitId, REMOVED_ITEM, threadPlace } from "../units";
import { useOpenUnit, useWorkflowView } from "./context";
import ItemChip from "./ItemChip";

/**
 * What a thread is on, wherever the thread shows away from it, as a way to
 * go there with the thread open: an item, coverage or impact as its item's
 * chip; a register by its module and name; a removed unit by what it said,
 * going to its register. Opening it focuses the thread's last message.
 * With `onOpenHere`, clicking it opens the thread right where the chip is
 * instead, the item's chip still previewing the item.
 */
const ThreadOwner = observer(function ThreadOwner({
  thread,
  moduleName = null,
  onOpenHere,
}: {
  /** The thread, of the module the view shows; with no messages, as a list of changes keeps it, opening it focuses its first. */
  thread: Pick<Thread, "id" | "unitId" | "register" | "removedUnit"> & { messages?: readonly unknown[] };
  /** The module's name, shown with a register's name while the project has modules turned on. */
  moduleName?: string | null;
  onOpenHere?: (chip: HTMLElement) => void;
}) {
  const { module, workflow } = useWorkflowView();
  const openUnit = useOpenUnit();
  const message = { threadId: thread.id, index: Math.max(0, (thread.messages?.length ?? 1) - 1) };
  const go = () => openUnit({ module: null, register: thread.register, unitId: threadPlace(thread), message }, null);
  if (thread.unitId != null && module.unitState(thread.unitId) != null) {
    const address = parseUnitId(thread.unitId);
    return address.kind === "item" ? (
      <ItemChip itemId={address.itemId} thread={message} onOpen={onOpenHere} />
    ) : (
      <ItemChip itemId={address.itemId} as={{ kind: address.kind, unitId: thread.unitId, register: thread.register }} thread={message} onOpen={onOpenHere} />
    );
  }
  const registerLabel = workflow.isRegister(thread.register) ? workflow.register(thread.register).label : thread.register;
  const label =
    thread.unitId == null
      ? [moduleName, registerLabel].filter((part) => part != null).join(" · ")
      : (thread.removedUnit?.text ?? module.removedItemText(parseUnitId(thread.unitId).itemId) ?? capitalized(REMOVED_ITEM));
  return <Chip size="small" variant="outlined" label={label} title={label} onClick={onOpenHere == null ? go : (event) => onOpenHere(event.currentTarget)} sx={{ maxWidth: 320 }} />;
});

export default ThreadOwner;
