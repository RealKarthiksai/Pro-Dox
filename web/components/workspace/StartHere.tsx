"use client";

import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";
import { isStartHere, orderPosts, SMALL_PROJECT, type Channel } from "@/lib/workspace";
import type { FeedData } from "./Feed";
import { MissingDocs } from "./MissingDocs";
import { Post } from "./Post";
import { PostList } from "./PostList";

/** One line per other channel: its first doc says what it is about. */
function ChannelRow({ channel, data }: { channel: Channel; data: FeedData }) {
  const first = orderPosts(data.docs, channel)[0]?.doc;
  return (
    <li className="border-t px-2 py-3">
      <Link href={data.to({ c: channel.key })} className="inline-flex min-h-8 items-baseline gap-2 font-semibold hover:underline" title={channel.title}>
        <span className="wrap-anywhere">{channel.name}</span> <span className="font-mono text-sm font-normal text-muted-foreground tabular-nums">{channel.count}</span>
      </Link>
      {first?.excerpt && <p className="line-clamp-1 text-sm wrap-anywhere text-muted-foreground">{first.excerpt}</p>}
    </li>
  );
}

const LISTED = new Set(["readmes", "agents", "folder", "type", "gen"]);

/** Where a project opens: its README, what is still missing, then everything (small projects) or a line per channel. */
export function StartHere({ data }: { data: FeedData }) {
  const { project, docs, channel, channels } = data;
  const plain = project.doc_scope === "all";
  const canWrite = Boolean(project.can?.propose);
  const readme = docs.find((d) => isStartHere(d.path));
  const rest = orderPosts(docs, channel).filter(({ doc }) => doc !== readme);
  const small = docs.filter((d) => d.source !== "generated").length <= SMALL_PROJECT;

  if (docs.length === 0) {
    return (
      <div className="space-y-4 px-2 py-6">
        <p>No Markdown files yet.</p>
        {canWrite && <Link href={data.to({ new: true })} className={buttonVariants()}>Write the first doc</Link>}
      </div>
    );
  }
  return (
    <>
      {readme ? (
        <section aria-label="Start here">
          <Post project={project} doc={readme} docs={docs} branch={data.branch} node={data.nodes.get(readme.doc_id)} maxTokens={data.maxTokens} open={data.target === readme.doc_id} hrefOf={data.hrefOf} featured />
        </section>
      ) : plain && (
        <div className="space-y-3 px-2 py-5">
          <p className="text-h3">No README yet</p>
          <p>A README is the first thing people and AI assistants look for.</p>
          {canWrite && <Link href={data.to({ new: true, title: "README" })} className={buttonVariants({ variant: "outline" })}>Write the README</Link>}
        </div>
      )}
      {!plain && canWrite && <MissingDocs project={project} branch={data.branch} newHref={data.to({ new: true })} />}
      {rest.length > 0 && <div className="border-t"><PostList items={rest} label="Docs" data={data} /></div>}
      {!small && (
        <section aria-labelledby="channels-title" className="pt-8">
          <h3 id="channels-title" className="px-2 pb-3 text-h3">The rest</h3>
          <ul className="border-b">{channels.filter((c) => LISTED.has(c.kind)).map((c) => <ChannelRow key={c.key} channel={c} data={data} />)}</ul>
        </section>
      )}
    </>
  );
}
