"use client";

import { DescriptionOutlined } from "@mui/icons-material";
import { Chip } from "@mui/material";
import saveAs from "file-saver";
import { useContext } from "react";

import { UserFacingError } from "lib/errors";

import { perform } from "./context";
import { threadFilesContext } from "./threadFiles";

/** A text file a thread message names; with `opens`, clicking it downloads it. */
export default function ThreadTextFile({ address, name, opens = true }: { address: string; name: string; opens?: boolean }) {
  const files = useContext(threadFilesContext);
  if (files == null) throw new Error("A file of a thread message must show inside the files of the page.");
  const download = () =>
    perform(async () => {
      const source = await files.read(address);
      if (source == null) throw new UserFacingError(`The file “${name}” is not stored here.`);
      saveAs(source, name);
    }, `“${name}” could not be downloaded. Try again, or reload the page.`);
  return (
    <Chip
      component="span"
      size="small"
      variant="outlined"
      icon={<DescriptionOutlined />}
      label={name}
      sx={{ maxWidth: "100%", verticalAlign: "bottom" }}
      {...(opens ? { onClick: () => void download(), "aria-label": `Download “${name}”` } : {})}
    />
  );
}
