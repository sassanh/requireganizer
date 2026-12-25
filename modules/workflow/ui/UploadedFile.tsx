"use client";

import { Box, Button, LinearProgress } from "@mui/material";
import { observer } from "mobx-react-lite";
import { type ReactNode, useContext } from "react";

import { threadUploadsContext } from "./uploads";

/** Room for the button on a file that shows narrower than it. */
const RETRY_WIDTH = 72;

/**
 * A file in a message being written, as `children` show it: dimmed until it
 * is uploaded, with how far it is along its bottom edge, or a button to try
 * again once that failed, on the file, or with `retryBeside`, for one that
 * shows as a line of text, after it.
 */
const UploadedFile = observer(function UploadedFile({
  address,
  name,
  retryBeside = false,
  onRetry,
  children,
}: {
  address: string;
  name: string;
  retryBeside?: boolean;
  onRetry: () => void;
  children: ReactNode;
}) {
  const uploads = useContext(threadUploadsContext);
  if (uploads == null) throw new Error("A file of a thread message must show inside the uploads of the page.");
  const state = uploads.stateOf(address);
  const failed = state === "failed";
  return (
    <Box component="span" sx={{ position: "relative", display: "inline-block", maxWidth: "100%", verticalAlign: "bottom", ...(failed && !retryBeside ? { minWidth: RETRY_WIDTH } : {}) }}>
      <Box component="span" sx={{ opacity: state == null ? 1 : 0.5, transition: "opacity 200ms" }}>
        {children}
      </Box>
      {state != null && !failed && (
        <LinearProgress
          variant="determinate"
          value={Math.round(state.sent * 100)}
          aria-label={`Uploading “${name}”`}
          sx={{ position: "absolute", left: 0, right: 0, bottom: 0, borderRadius: 1 }}
        />
      )}
      {failed && (
        <Button
          size="small"
          variant={retryBeside ? "text" : "contained"}
          aria-label={`Retry uploading “${name}”`}
          onClick={() => {
            uploads.retry(address);
            onRetry();
          }}
          sx={retryBeside ? { ml: 0.5, py: 0 } : { position: "absolute", top: "50%", left: "50%", transform: "translate(-50%, -50%)" }}
        >
          Retry
        </Button>
      )}
    </Box>
  );
});

export default UploadedFile;
