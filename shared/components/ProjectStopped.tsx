import { Button, Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle } from "@mui/material";

/** Over the whole page while the project's server is stopped: what happened, and the way to open the project again. */
export default function ProjectStopped({ message, onTryAgain }: { message: string; onTryAgain: () => void }) {
  return (
    <Dialog open fullWidth maxWidth="sm" aria-labelledby="project-stopped" slotProps={{ backdrop: { sx: { bgcolor: "background.default" } } }}>
      <DialogTitle id="project-stopped">This project is stopped</DialogTitle>
      <DialogContent>
        <DialogContentText>{message}</DialogContentText>
      </DialogContent>
      <DialogActions>
        {/* The page is left whole, as its connection is to the stopped project. */}
        <Button onClick={() => window.location.assign("/")}>Projects</Button>
        <Button variant="contained" autoFocus onClick={onTryAgain}>
          Try again
        </Button>
      </DialogActions>
    </Dialog>
  );
}
