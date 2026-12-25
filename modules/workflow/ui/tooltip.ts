"use client";

import { useEffect, useState } from "react";

/**
 * What opens and closes a tooltip that shows while its child is pointed at
 * or focused by keyboard, as MUI's own does, with Escape closing it alone:
 * nothing behind it acts on that key. For that it hears the key on the
 * window as it is captured, which nothing else may do: what must hear keys
 * before the rest of the page captures them on the document.
 */
export function useTooltipOpen(): { open: boolean; onOpen: () => void; onClose: () => void } {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      event.preventDefault();
      setOpen(false);
    };
    window.addEventListener("keydown", closeOnEscape, true);
    return () => window.removeEventListener("keydown", closeOnEscape, true);
  }, [open]);
  return { open, onOpen: () => setOpen(true), onClose: () => setOpen(false) };
}
