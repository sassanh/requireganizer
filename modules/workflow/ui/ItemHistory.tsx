"use client";

import { Draw, History, PushPin, PushPinOutlined } from "@mui/icons-material";
import {
  Alert,
  Box,
  Button,
  ButtonBase,
  ClickAwayListener,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  LinearProgress,
  Stack,
  Tooltip,
  Typography,
} from "@mui/material";
import { observer } from "mobx-react-lite";
import { type ReactNode, useEffect, useState } from "react";

import { getUserFacingErrorMessage } from "lib/errors";
import { useProject } from "projectContext";

import { type ItemHistory, type ItemVersion, type KeptVersion, type SignatureMark, signerLabel } from "../records";
import { useWorkflowView } from "./context";
import VersionDiff from "./VersionDiff";

/** A time as the history shows it; one not known or not kept says so. */
function timeLabel(at: string | null): string {
  return at == null ? "Time not known" : new Date(at).toLocaleString();
}

/** When an item was added, as its card says it quietly; nothing when that is not known. */
export function AddedLine({ addedAt }: { addedAt: string | null }) {
  if (addedAt == null) return null;
  return (
    <Typography variant="caption" sx={{ color: "text.disabled" }}>
      Added {new Date(addedAt).toLocaleDateString()}
    </Typography>
  );
}

/** Who signed a version and when, one signature a line. */
function signatureLines(marks: readonly SignatureMark[]): string {
  return marks.map((mark) => `Signed by ${signerLabel(mark.signer)}${mark.at == null ? "" : ` on ${new Date(mark.at).toLocaleString()}`}`).join("\n");
}

/** Which other version the fixed spot shows the shown version's diff with. */
type DiffWith = "previous" | "next" | "pinned";

const DIFF_LABELS: Record<DiffWith, string> = { previous: "Diff to previous", next: "Diff to next", pinned: "Diff to pinned" };

/**
 * The button that opens an item's history, read from the project when it
 * opens: only the times of its versions, each signed one marked. Hovering
 * or focusing a time shows that version in one fixed spot, which offers its
 * diff to the previous version, to the next one and to the pinned one, each
 * shown while hovered or focused. The pinned version is the latest unless
 * another is pinned, so any two versions can be compared. A click keeps a
 * version or a diff shown until a click elsewhere, for phones, keyboards and
 * long diffs.
 */
export const ItemHistoryButton = observer(function ItemHistoryButton({
  itemId,
  kind,
  revision,
  renderVersion,
}: {
  itemId: string;
  kind: string;
  /** The item's revision now and its signature's time, so an open history reads again once either changes. */
  revision: string;
  renderVersion: (version: ItemVersion) => ReactNode;
}) {
  const { module } = useWorkflowView();
  const { itemHistory } = useProject();
  const [open, setOpen] = useState(false);
  const [history, setHistory] = useState<ItemHistory | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const scopeId = module.project?.scopeIdOf(module) ?? null;

  useEffect(() => {
    if (!open || scopeId == null) return;
    let current = true;
    setProblem(null);
    itemHistory(scopeId, itemId).then(
      (read) => {
        if (current) setHistory(read);
      },
      (error: unknown) => {
        if (current) setProblem(getUserFacingErrorMessage(error, "The item's history could not be read."));
      },
    );
    return () => {
      current = false;
    };
  }, [open, scopeId, itemId, revision, itemHistory]);

  if (scopeId == null) return null;
  return (
    <>
      <Tooltip title="When each version was made, its diffs and its signatures">
        <Button size="small" color="inherit" startIcon={<History fontSize="small" />} onClick={() => setOpen(true)} sx={{ color: "text.secondary", minWidth: 0, py: 0 }}>
          History
        </Button>
      </Tooltip>
      {/* A fixed height: what is shown changes as the pointer moves, so a dialog that fit it would move what is under the pointer. */}
      <Dialog open={open} onClose={() => setOpen(false)} fullWidth maxWidth="md" sx={{ "& .MuiDialog-paper": { height: "min(640px, 85vh)" } }}>
        <DialogTitle>History</DialogTitle>
        <DialogContent sx={{ display: "flex", flexDirection: "column", minHeight: 0 }}>
          {problem != null ? (
            <Alert severity="error">{problem}</Alert>
          ) : history == null ? (
            <LinearProgress />
          ) : history.versions.length === 0 ? (
            <Typography color="text.secondary">No versions of this item are kept{history.addedAt == null ? "" : `; it was added ${timeLabel(history.addedAt)}`}.</Typography>
          ) : (
            <HistoryPanel kind={kind} history={history} renderVersion={renderVersion} />
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setOpen(false)}>Close</Button>
        </DialogActions>
      </Dialog>
    </>
  );
});

function HistoryPanel({ kind, history, renderVersion }: { kind: string; history: ItemHistory; renderVersion: (version: ItemVersion) => ReactNode }) {
  const versions = history.versions;
  const latest = versions.length - 1;
  // Null shows the latest version, as for the pin.
  const [shown, setShown] = useState<number | null>(null);
  const [shownKept, setShownKept] = useState(false);
  // Null pins the latest version, whichever that is as the history is read again.
  const [pinned, setPinned] = useState<number | null>(null);
  const [diff, setDiff] = useState<DiffWith | null>(null);
  const [diffKept, setDiffKept] = useState(false);
  // A history read again keeps what is shown and pinned where it still is.
  const shownIndex = shown == null ? latest : Math.min(shown, latest);
  const pinnedIndex = pinned == null ? latest : Math.min(pinned, latest);
  const other: Record<DiffWith, number | null> = {
    previous: shownIndex > 0 ? shownIndex - 1 : null,
    next: shownIndex < latest ? shownIndex + 1 : null,
    pinned: pinnedIndex === shownIndex ? null : pinnedIndex,
  };

  const show = (index: number, keep: boolean) => {
    if (shownKept && !keep && index !== shownIndex) return;
    setShown(index === latest ? null : index);
    if (keep) setShownKept(true);
    if (!diffKept || index !== shownIndex) {
      setDiff(null);
      setDiffKept(false);
    }
  };
  const showDiff = (with_: DiffWith | null, keep: boolean) => {
    if (diffKept && !keep) return;
    setDiff(with_);
    setDiffKept(keep && with_ != null);
  };

  return (
    <ClickAwayListener
      onClickAway={() => {
        setShownKept(false);
        setDiffKept(false);
      }}
    >
      <Stack direction={{ xs: "column", sm: "row" }} sx={{ gap: 2, flex: 1, minHeight: 0 }}>
        <Stack component="ol" sx={{ listStyle: "none", m: 0, p: 0, minWidth: 220, flexShrink: 0, gap: 0.25, overflowY: "auto", maxHeight: { xs: "35%", sm: "none" } }} aria-label="Versions">
          {[...versions.keys()].reverse().map((index) => (
            <TimeRow
              key={index}
              kept={versions[index]!}
              label={index === 0 && history.addedAt != null && versions[0]!.at === history.addedAt ? "Added" : null}
              shown={index === shownIndex}
              pinned={index === pinnedIndex}
              onShow={(keep) => show(index, keep)}
              onPin={() => setPinned(index === latest ? null : index)}
            />
          ))}
        </Stack>
        <Box
          sx={{ flex: 1, minWidth: 0, minHeight: 0, display: "flex", flexDirection: "column", p: 1.5, borderRadius: 1, border: 1, borderColor: "divider" }}
          onClick={(event) => {
            // A click inside the spot that is on no target lets go of what a click kept.
            if (event.target === event.currentTarget) {
              setShownKept(false);
              setDiffKept(false);
              setDiff(null);
            }
          }}
        >
          <Typography variant="subtitle2">
            {timeLabel(versions[shownIndex]!.at)}
            {shownIndex === latest ? " · current" : ""}
          </Typography>
          <Stack direction="row" sx={{ gap: 1, flexWrap: "wrap", my: 1, flexShrink: 0 }}>
            {(Object.keys(DIFF_LABELS) as DiffWith[]).map((with_) => (
              <Button
                key={with_}
                size="small"
                sx={{ py: 0.25 }}
                variant={diff === with_ ? "contained" : "outlined"}
                disabled={other[with_] == null}
                onMouseEnter={() => showDiff(with_, false)}
                onMouseLeave={() => showDiff(null, false)}
                onFocus={() => showDiff(with_, false)}
                onBlur={() => showDiff(null, false)}
                onClick={() => showDiff(diffKept && diff === with_ ? null : with_, !(diffKept && diff === with_))}
              >
                {DIFF_LABELS[with_]}
              </Button>
            ))}
          </Stack>
          {/* What is shown scrolls in place, so the spot keeps its size whatever it shows. */}
          <Box sx={{ flex: 1, minHeight: 0, overflowY: "auto" }}>
            {diff != null && other[diff] != null ? (
              <PairDiff kind={kind} versions={versions} one={shownIndex} other={other[diff]} with_={diff} />
            ) : (
              <Stack spacing={1}>
                {versions[shownIndex]!.version.removed && (
                  <Typography variant="body2" color="text.secondary">
                    Removed
                  </Typography>
                )}
                {renderVersion(versions[shownIndex]!.version)}
                {versions[shownIndex]!.signatures.length > 0 && (
                  <Typography variant="caption" color="text.secondary" sx={{ whiteSpace: "pre-line" }}>
                    {signatureLines(versions[shownIndex]!.signatures)}
                  </Typography>
                )}
              </Stack>
            )}
          </Box>
        </Box>
      </Stack>
    </ClickAwayListener>
  );
}

/** One version's time in the list, with its sign mark and its pin. */
function TimeRow({
  kept,
  label,
  shown,
  pinned,
  onShow,
  onPin,
}: {
  kept: KeptVersion;
  label: string | null;
  shown: boolean;
  pinned: boolean;
  onShow: (keep: boolean) => void;
  onPin: () => void;
}) {
  return (
    <Stack component="li" direction="row" sx={{ alignItems: "center", gap: 0.5 }}>
      <ButtonBase
        onMouseEnter={() => onShow(false)}
        onFocus={() => onShow(false)}
        onClick={() => onShow(true)}
        sx={{ flexGrow: 1, justifyContent: "flex-start", px: 1, py: 0.5, borderRadius: 1, bgcolor: shown ? "action.selected" : undefined, "&:hover": { bgcolor: "action.hover" } }}
      >
        <Typography variant="body2" sx={{ textAlign: "left" }}>
          {timeLabel(kept.at)}
          {label == null ? "" : ` · ${label}`}
        </Typography>
      </ButtonBase>
      {kept.signatures.length > 0 && (
        <Tooltip title={<Box sx={{ whiteSpace: "pre-line" }}>{signatureLines(kept.signatures)}</Box>}>
          <Draw fontSize="small" color="success" aria-label="Signed" />
        </Tooltip>
      )}
      <Tooltip title={pinned ? "Pinned: other versions' diff to pinned compares with it" : "Pin, to compare other versions with it"}>
        <IconButton size="small" onClick={onPin} aria-pressed={pinned} aria-label="Pin">
          {pinned ? <PushPin fontSize="small" /> : <PushPinOutlined fontSize="small" />}
        </IconButton>
      </Tooltip>
    </Stack>
  );
}

/** How the shown version differs from another, from the older of the two to the newer. */
function PairDiff({ kind, versions, one, other, with_ }: { kind: string; versions: readonly KeptVersion[]; one: number; other: number; with_: DiffWith }) {
  const [from, to] = one < other ? [one, other] : [other, one];
  const caption =
    with_ === "previous"
      ? `From the previous version, ${timeLabel(versions[from]!.at)}, to this one`
      : with_ === "next"
        ? `From this version to the next, ${timeLabel(versions[to]!.at)}`
        : one < other
          ? `From this version to the pinned one, ${timeLabel(versions[to]!.at)}`
          : `From the pinned version, ${timeLabel(versions[from]!.at)}, to this one`;
  return <VersionDiff kind={kind} signed={versions[from]!.version} current={versions[to]!.version} caption={caption} />;
}
