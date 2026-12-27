import { createTheme, type Theme } from "@mui/material";

/** The edge of what opens over the page, enough to tell it from another one behind it, which has the same background. */
const overlayEdge = (theme: Theme) => ({ border: `1px solid ${theme.alpha(theme.vars.palette.text.primary, 0.18)}` });

export const theme = createTheme({
  cssVariables: true,
  colorSchemes: {
    light: {
      palette: {
        primary: {
          main: "#2e6559",
        },
      },
    },
    dark: {
      palette: {
        primary: {
          main: "#25ac84",
        },
      },
    },
  },
  components: {
    MuiPaper: {
      styleOverrides: {
        // The elevation of every menu and popover, and of each paper the page itself opens over others, such as a thread or a list of suggestions.
        elevation8: ({ theme }) => overlayEdge(theme),
      },
    },
    MuiAutocomplete: {
      styleOverrides: {
        // Its list of options opens as a menu does, at an elevation of its own.
        paper: ({ theme }) => overlayEdge(theme),
      },
    },
    MuiTooltip: {
      styleOverrides: {
        tooltip: ({ theme }) => ({
          backgroundColor: theme.vars.palette.background.paper,
          color: theme.vars.palette.text.primary,
          border: `1px solid ${theme.vars.palette.divider}`,
          boxShadow: theme.shadows[4],
          borderRadius: theme.shape.borderRadius,
          fontSize: "0.8125rem",
          fontWeight: theme.typography.fontWeightRegular,
          padding: theme.spacing(1, 1.5),
        }),
        arrow: ({ theme }) => ({
          color: theme.vars.palette.background.paper,
        }),
      },
    },
  },
});
