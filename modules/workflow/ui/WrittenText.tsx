"use client";

import { DescriptionOutlined, ImageOutlined } from "@mui/icons-material";
import { Box, Typography } from "@mui/material";
import { createContext, memo, useContext } from "react";
import ReactMarkdown, { type Components, defaultUrlTransform } from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";

import { filesIn, FileType, mentionedItem, type NamedFile, namedFile } from "../threads";
import { rehypeChangeMarks } from "./changeMarks";
import { ItemMention } from "./ItemChip";
import ThreadImage from "./ThreadImage";
import ThreadTextFile from "./ThreadTextFile";

/** A mention inside words a change added or removed reads in their color, underlined, as the link's own color is lost on the mark's background. */
const MARKED_MENTION_SX = { "& .MuiLink-root, & .MuiLink-root:hover, & .MuiLink-root:focus-visible": { color: "inherit", textDecoration: "underline" } } as const;

const listSx = { my: 0.5, pl: 3, ml: 0, listStylePosition: "outside", minWidth: 0 } as const;

/** A marked mention's address and a file's are kept as written; every other address as Markdown keeps it. */
function urlTransform(url: string): string {
  return mentionedItem(url) == null && namedFile(url) == null ? defaultUrlTransform(url) : url;
}

/** What a written text is shown as, for the parts it renders to. */
interface Written {
  text: string;
  variant: "body1" | "body2";
  namesFiles: boolean;
}

const writtenContext = createContext<Written>({ text: "", variant: "body2", namesFiles: false });

/** A file the written text names, or its name alone where the text names its files. */
function WrittenFile({ type, address }: Pick<NamedFile, "type" | "address">) {
  const { text, namesFiles } = useContext(writtenContext);
  const name = filesIn(text).find((file) => file.type === type && file.address === address)?.name ?? "";
  const isImage = type === FileType.Image;
  if (!namesFiles) return isImage ? <ThreadImage address={address} name={name} /> : <ThreadTextFile address={address} name={name} />;
  const Icon = isImage ? ImageOutlined : DescriptionOutlined;
  return (
    <>
      <Icon aria-label={isImage ? "Image" : "Text file"} sx={{ fontSize: "1.2em", verticalAlign: "text-bottom" }} /> {name}
    </>
  );
}

const Paragraph: Components["p"] = function Paragraph({ children }) {
  const { variant } = useContext(writtenContext);
  return <Typography component="p" variant={variant} sx={{ my: 1 }}>{children}</Typography>;
};

const ListItem: Components["li"] = function ListItem({ children }) {
  const { variant } = useContext(writtenContext);
  return <Typography component="li" variant={variant} sx={{ display: "list-item", my: 0.5 }}>{children}</Typography>;
};

/** What each element of the Markdown shows as: the same components for every text, so that a text shown again keeps the elements it has rather than making each of them anew. */
const COMPONENTS: Components = {
  ins: ({ children }) => <Box component="ins" sx={{ bgcolor: "success.light", color: "success.contrastText", textDecoration: "none", ...MARKED_MENTION_SX }}>{children}</Box>,
  del: ({ children }) => <Box component="del" sx={{ bgcolor: "error.light", color: "error.contrastText", ...MARKED_MENTION_SX }}>{children}</Box>,
  p: Paragraph,
  a: ({ node: _node, href, children, ...props }) => {
    const file = href == null ? null : namedFile(href);
    if (file != null) return <WrittenFile {...file} />;
    const mentioned = href == null ? null : mentionedItem(href);
    return mentioned == null ? <a href={href} {...props}>{children}</a> : <ItemMention itemId={mentioned.itemId} form={mentioned.form} />;
  },
  // A file named as Markdown writes an image, with a "!", is the same file.
  img: ({ node: _node, src, alt, ...props }) => {
    const file = typeof src === "string" ? namedFile(src) : null;
    return file == null ? <Box component="img" src={src} alt={alt} {...props} /> : <WrittenFile {...file} />;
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
 * names, and each file of a thread message as that image or text file, or,
 * with `namesFiles`, as for a preview of a line or two, by its name. With
 * `lead`, such as a kind's "The system must", the text follows it, in its
 * first paragraph when the text starts with one. With `marksChanges`, the
 * text is two versions as `markedDiff` merges them, and the words added and
 * removed show as such.
 */
const WrittenText = memo(function WrittenText({
  text,
  variant = "body2",
  lead,
  marksChanges = false,
  namesFiles = false,
}: {
  text: string;
  variant?: "body1" | "body2";
  lead?: string;
  marksChanges?: boolean;
  namesFiles?: boolean;
}) {
  return (
    <writtenContext.Provider value={{ text, variant, namesFiles }}>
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
    </writtenContext.Provider>
  );
});

export default WrittenText;
