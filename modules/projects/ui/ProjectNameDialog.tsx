import { Button, Dialog, DialogActions, DialogContent, DialogTitle, Stack, TextField } from "@mui/material";

import { hasProjectName, type ProjectIdentity } from "lib/projectStorage";

/** Why a project cannot take `name`, for the field to show; null when it can. `others` are the projects it must differ from. */
function nameProblem(others: readonly ProjectIdentity[], name: string): string | null {
  const trimmed = name.trim();
  return trimmed.length > 0 && hasProjectName(others, trimmed) ? "A project with this name already exists." : null;
}

/** A dialog that asks for a project's name, shown in red while another project has it. */
export default function ProjectNameDialog({
  open,
  title,
  action,
  name,
  others,
  onNameChange,
  onClose,
  onSubmit,
}: {
  open: boolean;
  title: string;
  action: string;
  name: string;
  /** The projects whose names this one must differ from. */
  others: readonly ProjectIdentity[];
  onNameChange: (name: string) => void;
  onClose: () => void;
  onSubmit: () => void;
}) {
  const problem = nameProblem(others, name);
  const submittable = name.trim().length > 0 && problem == null;
  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="sm">
      <DialogTitle>{title}</DialogTitle>
      <DialogContent>
        <Stack sx={{ gap: 2, mt: 1 }}>
          <TextField
            autoFocus
            fullWidth
            error={problem != null}
            helperText={problem ?? undefined}
            label="Project name"
            value={name}
            onChange={(event) => onNameChange(event.target.value)}
            onFocus={(event) => event.target.select()}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              event.preventDefault();
              if (submittable) onSubmit();
            }}
          />
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="contained" onClick={onSubmit} disabled={!submittable}>
          {action}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
