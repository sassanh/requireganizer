"use client";

import { Box } from "@mui/material";

/** A dot in the attention color, read out as what needs the spec owner where it stands, such as "holds signable units". */
export default function AttentionDot({ label }: { label: string }) {
  return <Box component="span" role="img" aria-label={label} sx={{ width: 8, height: 8, flexShrink: 0, borderRadius: "50%", bgcolor: "warning.main" }} />;
}
