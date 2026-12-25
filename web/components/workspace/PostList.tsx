"use client";

import { Post } from "./Post";
import type { FeedData } from "./Feed";
import type { PostItem } from "@/lib/workspace";

/** Posts in reading order. Posts off screen are not painted, but stay in the tab order, in find-in-page and for screen readers. */
export function PostList({ items, label, data, summaries }: { items: PostItem[]; label: string; data: FeedData; summaries?: Map<string, string> }) {
  return (
    <ol aria-label={label}>
      {items.map(({ divider, doc }) => (
        <li key={doc.doc_id} className="[contain-intrinsic-size:auto_136px] [content-visibility:auto]">
          {divider !== undefined && <p className="border-t px-2 pt-6 pb-1 font-mono text-sm font-semibold wrap-anywhere">{divider || "At the top"}</p>}
          <div className={divider === undefined ? "border-t [li:first-child>&]:border-t-0" : undefined}>
            <Post
              project={data.project} doc={doc} docs={data.docs} branch={data.branch} node={data.nodes.get(doc.doc_id)} maxTokens={data.maxTokens}
              open={data.target === doc.doc_id} hrefOf={data.hrefOf} summary={summaries?.get(doc.doc_id)}
            />
          </div>
        </li>
      ))}
    </ol>
  );
}
