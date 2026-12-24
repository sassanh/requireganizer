"use client";

import { Box, ButtonBase, Dialog, Skeleton, Typography } from "@mui/material";
import { useContext, useEffect, useState } from "react";

import type { MessageImage } from "../images";
import { imageSource, threadImagesContext } from "./threadImages";

/** How tall an image shows in a message, whatever its own height, so that nothing below it moves once it is read. */
const SHOWN_HEIGHT = 160;

/** The image at an address: undefined while it is read, null when the project does not keep it. */
function useThreadImage(address: string): MessageImage | null | undefined {
  const images = useContext(threadImagesContext);
  if (images == null) throw new Error("An image of a thread message must show inside the images of the page.");
  const [read, setRead] = useState<{ address: string; image: MessageImage | null } | null>(null);
  const held = images.heldAt(address);
  const isHeld = held != null;
  useEffect(() => {
    if (isHeld) return;
    let current = true;
    const show = (image: MessageImage | null) => {
      if (current) setRead({ address, image });
    };
    images.read(address).then(show, (error: unknown) => {
      console.error("An image of a thread message could not be read.", error);
      show(null);
    });
    return () => {
      current = false;
    };
  }, [images, address, isHeld]);
  return held ?? (read?.address === address ? read.image : undefined);
}

/** An image a thread message names, at `height`; with `opens`, clicking it shows it as large as the page allows. */
export default function ThreadImage({ address, name, height = SHOWN_HEIGHT, opens = true }: { address: string; name: string; height?: number; opens?: boolean }) {
  const image = useThreadImage(address);
  const [open, setOpen] = useState(false);
  if (image === undefined) return <Skeleton component="span" variant="rounded" width={height * 1.5} height={height} sx={{ display: "inline-block", verticalAlign: "bottom" }} />;
  if (image === null) {
    return (
      <Typography component="span" variant="body2" color="text.secondary">
        The image “{name}” is not stored here.
      </Typography>
    );
  }
  const source = imageSource(image);
  const shown = (
    <Box
      component="img"
      src={source}
      alt={name}
      draggable={false}
      sx={{ display: "inline-block", height, maxWidth: "100%", verticalAlign: "bottom", objectFit: "scale-down", objectPosition: "left top", borderRadius: 1 }}
    />
  );
  if (!opens) return shown;
  return (
    <>
      <ButtonBase
        onClick={() => setOpen(true)}
        sx={{ maxWidth: "100%", verticalAlign: "bottom", borderRadius: 1, cursor: "zoom-in", "&:focus-visible": { boxShadow: (theme) => `0 0 0 2px ${theme.vars.palette.primary.main}` } }}
      >
        {shown}
      </ButtonBase>
      {/* What is pressed on the open image is not the thread's around it. */}
      <Dialog open={open} onClose={() => setOpen(false)} maxWidth={false} aria-label={name} onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
        <Box component="img" src={source} alt={name} onClick={() => setOpen(false)} sx={{ display: "block", maxWidth: "100%", maxHeight: "calc(100vh - 64px)", objectFit: "contain", cursor: "zoom-out" }} />
      </Dialog>
    </>
  );
}
