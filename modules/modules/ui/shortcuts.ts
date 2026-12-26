import type { ShortcutSpec } from "actions/shortcutText";

/** Turn the list of modules into tiles to move, and back. */
export const arrangeShortcut: ShortcutSpec = { key: "m" };

/** Show the modules as a graph of their dependencies, and as a list again. */
export const viewShortcut: ShortcutSpec = { key: "v" };

/** Search the items and the modules of the project. */
export const searchShortcut: ShortcutSpec = { key: "/" };
