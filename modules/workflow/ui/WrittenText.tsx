"use client";

import { Box, Typography } from "@mui/material";
import { createContext, memo, useContext } from "react";
import ReactMarkdown, { type Components, defaultUrlTransform } from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";

import { mentionedItem } from "../threads";
import { rehypeChangeMarks } from "./changeMarks";
import { ItemMention } from "./ItemChip";

/** A mention inside words a change added or removed reads in their color, underlined, as the link's own color is lost on the mark's background. */
const MARKED_MENTION_SX = { "& .MuiLink-root, & .MuiLink-root:hover, & .MuiLink-root:focus-visible": { color: "inherit", textDecoration: "underline" } } as const;

const listSx = { my: 0.5, pl: 3, ml: 0, listStylePosition: "outside", minWidth: 0 } as const;

/** A marked mention's address is kept as written; every other address as Markdown keeps it. */
function urlTransform(url: string): string {
  return mentionedItem(url) == null ? defaultUrlTransform(url) : url;
}

/** The size the written text shows at, for the parts it renders to. */
const variantContext = createContext<"body1" | "body2">("body2");

const Paragraph: Components["p"] = function Paragraph({ children }) {
  const variant = useContext(variantContext);
  return <Typography component="p" variant={variant} sx={{ my: 1 }}>{children}</Typography>;
};

const ListItem: Components["li"] = function ListItem({ children }) {
  const variant = useContext(variantContext);
  return <Typography component="li" variant={variant} sx={{ display: "list-item", my: 0.5 }}>{children}</Typography>;
};

/** What each element of the Markdown shows as: the same components for every text, so that a text shown again keeps the elements it has rather than making each of them anew. */
const COMPONENTS: Components = {
  ins: ({ children }) => <Box component="ins" sx={{ bgcolor: "success.light", color: "success.contrastText", textDecoration: "none", ...MARKED_MENTION_SX }}>{children}</Box>,
  del: ({ children }) => <Box component="del" sx={{ bgcolor: "error.light", color: "error.contrastText", ...MARKED_MENTION_SX }}>{children}</Box>,
  p: Paragraph,
  a: ({ node: _node, href, children, ...props }) => {
    const mentioned = href == null ? null : mentionedItem(href);
    return mentioned == null ? <a href={href} {...props}>{children}</a> : <ItemMention itemId={mentioned.itemId} form={mentioned.form} />;
  },
  // The app-wide CSS reset removes list indentation; without these
  // the outside-positioned markers overflow or misalign.
  ul: ({ children }) => <Box component="ul" sx={{ ...listSx, listStyleType: "disc" }}>{children}</Box>,
  ol: ({ children }) => <Box component="ol" sx={{ ...listSx, listStyleType: "decimal" }}>{children}</Box>,
  li: ListItem,
  hr: () => <Box component="hr" sx={{ my: 1, border: "none", borderTop: 1, borderColor: "divider" }} />,
  code: ({ children }) => (
    <Box component="code" sx={{ fontFamily: "monospace", fontSize: 12, px: 0.5, borderRadius: 0.5, bgcolor: (theme) => theme.alpha(theme.vars.palette.text.primary, 0.08) }}>
      {children}
    </Box>
  ),
  pre: ({ children }) => (
    <Box component="pre" sx={{ m: 0, p: 1, overflowX: "auto", borderRadius: 1, fontSize: 12, bgcolor: (theme) => theme.alpha(theme.vars.palette.text.primary, 0.06) }}>
      {children}
    </Box>
  ),
};

/**
 * Text as its writer wrote it, an item's or a thread message's, rendered as
 * Markdown with each line break kept, each marked mention as the item it
 * names. With `lead`, such as a kind's "The system must", the text follows
 * it, in its first paragraph when the text starts with one. With
 * `marksChanges`, the text is two versions as `markedDiff` merges them, and
 * the words added and removed show as such.
 */
const WrittenText = memo(function WrittenText({
  text,
  variant = "body2",
  lead,
  marksChanges = false,
}: {
  text: string;
  variant?: "body1" | "body2";
  lead?: string;
  marksChanges?: boolean;
}) {
  return (
    <variantContext.Provider value={variant}>
      {/* The paragraph after the lead flows on from it. */}
      <Box sx={{ "& > :first-of-type": { mt: 0 }, "& > :last-child": { mb: 0 }, "& > span + p": { display: "inline" } }}>
        {lead != null && (
          <Typography component="span" variant={variant} sx={{ color: "text.secondary", fontWeight: 600 }}>
            {`${lead} `}
          </Typography>
        )}
        <ReactMarkdown remarkPlugins={[remarkGfm, remarkBreaks]} rehypePlugins={marksChanges ? [rehypeChangeMarks] : []} urlTransform={urlTransform} components={COMPONENTS}>
          {text}
        </ReactMarkdown>
      </Box>
    </variantContext.Provider>
  );
});

export default WrittenText;
