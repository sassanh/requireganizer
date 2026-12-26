"use client";

import { Box } from "@mui/material";
import type { ComponentPropsWithRef } from "react";

/**
 * A dot read out as what needs the spec owner where it stands, such as
 * "holds signable units": orange, or in the color of the Sign button for
 * `primary`. It takes what a tooltip around it gives its child.
 */
export default function AttentionDot({ label, color = "warning", ...given }: { label: string; color?: "warning" | "primary" } & Omit<ComponentPropsWithRef<"span">, "color">) {
  return <Box component="span" {...given} role="img" aria-label={label} sx={{ width: 8, height: 8, flexShrink: 0, borderRadius: "50%", bgcolor: `${color}.main` }} />;
}
