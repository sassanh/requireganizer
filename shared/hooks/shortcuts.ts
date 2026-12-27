import { useEffect } from "react";

export interface ShortcutBinding {
  id: string;
  /** Matched against event.key, case-insensitively. */
  key: string;
  /** The primary modifier: Cmd on macOS, Ctrl elsewhere. No per-site platform branches. */
  mod?: boolean;
  ctrl?: boolean;
  meta?: boolean;
  shift?: boolean;
  alt?: boolean;
  /** Extra context check (typing focus, dialogs...). True means fire. */
  when?: (event: KeyboardEvent) => boolean;
  action: () => void;
}

export function isMacPlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  const userAgentData = (
    navigator as Navigator & { userAgentData?: { platform?: string } }
  ).userAgentData;
  const platform =
    userAgentData?.platform ?? navigator.platform ?? "";
  return /mac/i.test(platform);
}

/** Focus sits in a field the user can type in: leave its keys alone. */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLSelectElement) return true;
  if (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement
  ) {
    return !target.readOnly && !target.disabled;
  }
  return false;
}

/** What is an overlay: a transient one, or anywhere in an open modal, such as what is around its dialog. */
const OVERLAY = '[role="dialog"], [role="menu"], [role="listbox"], .MuiModal-root';

/** Focus sits in an overlay: leave its keys alone. */
export function isOverlayTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && target.closest(OVERLAY) != null;
}

/**
 * On the element of an overlay that takes the focus, its dialog where it is
 * one: the overlay shows the project and changes with it, as a thread or a
 * list of threads does, so undo and redo act from it, their effect in sight.
 */
export const SHOWS_PROJECT = { "data-shows-project": true } as const;

/** Whether the overlay nearest to where the focus sits shows the project, as it says with `SHOWS_PROJECT`; null outside every overlay. */
export function overlayShowsProject(target: EventTarget | null): boolean | null {
  const nearest = target instanceof HTMLElement ? target.closest(`${OVERLAY}, [data-shows-project]`) : null;
  return nearest == null ? null : nearest.matches("[data-shows-project]");
}

/** The keyboard-selected frame (the bordered one), if focus is inside one. */
export function selectedNavigateFrame(): HTMLElement | null {
  const active =
    document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
  if (active == null) return null;
  return active.closest("[data-navigate-card]");
}

/** Whether a key is a sign, such as "/": no letter, digit or named key. Some keyboards need Shift to write it. */
function isSign(key: string): boolean {
  return /^[^\p{L}\p{N}\s]$/u.test(key);
}

/** Whether a key press is a shortcut's: its key, with exactly its modifiers, but for Shift with a sign, which the sign pressed says already unless the shortcut speaks of Shift. */
export function matchesShortcut(binding: Pick<ShortcutBinding, "key" | "mod" | "ctrl" | "meta" | "shift" | "alt">, event: Pick<KeyboardEvent, "defaultPrevented" | "key" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey">): boolean {
  if (event.defaultPrevented) return false;
  if (event.key.toLowerCase() !== binding.key.toLowerCase()) return false;
  const mac = isMacPlatform();
  const wantCtrl = binding.ctrl ?? (binding.mod === true && !mac);
  const wantMeta = binding.meta ?? (binding.mod === true && mac);
  return (
    event.ctrlKey === wantCtrl &&
    event.metaKey === wantMeta &&
    event.shiftKey === (binding.shift ?? (isSign(binding.key) && event.shiftKey)) &&
    event.altKey === (binding.alt ?? false)
  );
}

const bindings = new Set<ShortcutBinding>();
let installed = false;

function handleKeyDown(event: KeyboardEvent): void {
  for (const binding of bindings) {
    if (!matchesShortcut(binding, event)) continue;
    if (binding.when != null && !binding.when(event)) continue;
    event.preventDefault();
    binding.action();
    return;
  }
}

function registerShortcut(binding: ShortcutBinding): () => void {
  if (!installed) {
    window.addEventListener("keydown", handleKeyDown);
    installed = true;
  }
  bindings.add(binding);
  return () => {
    bindings.delete(binding);
    if (bindings.size === 0 && installed) {
      window.removeEventListener("keydown", handleKeyDown);
      installed = false;
    }
  };
}

/**
 * Declare a keyboard shortcut against the single shared listener.
 * Hoist the binding to module level so its identity is stable; actions
 * must read live state (store, DOM), never close over render scope.
 */
export function useShortcut(binding: ShortcutBinding): void {
  useEffect(() => registerShortcut(binding), [binding]);
}
