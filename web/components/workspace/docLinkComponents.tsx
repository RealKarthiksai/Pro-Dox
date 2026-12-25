import Link from "next/link";
import type { Components } from "react-markdown";
import { resolveDocLink, type LinkContext } from "@/lib/docLinks";

interface Options extends LinkContext {
  /** The address of a doc in this workspace. */
  hrefOf: (docId: string, anchor?: string) => string;
  /** The doc whose text this is; set where its sections are not on the page, so "#section" opens it there. */
  sectionsOf?: string;
}

/** How Markdown links render: docs of this project open here, everything else in a new tab, dead ends as plain text. */
export function docLinkComponents({ hrefOf, sectionsOf, ...context }: Options): Pick<Components, "a"> {
  return {
    a: ({ href, children }) => {
      const link = resolveDocLink(href, context);
      switch (link.kind) {
        case "doc": return <Link href={hrefOf(link.docId, link.anchor)}>{children}</Link>;
        case "section": return sectionsOf ? <Link href={hrefOf(sectionsOf, link.anchor)}>{children}</Link> : <a href={`#${link.anchor}`}>{children}</a>;
        case "external": return <a href={link.url} target="_blank" rel="noopener noreferrer">{children}</a>;
        default: return <>{children}</>;
      }
    },
  };
}
