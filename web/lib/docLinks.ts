/** Where a link inside a doc leads. */
export type DocLink =
  | { kind: "external"; url: string }
  | { kind: "section"; anchor: string }
  | { kind: "doc"; docId: string; anchor?: string }
  | { kind: "none" };

export interface LinkContext {
  /** The path of the doc the link is in. */
  fromPath: string;
  /** The docs of the project; null while they load. */
  nodes: readonly { doc_id: string; path: string }[] | null;
  githubRepo: string | null | undefined;
  branch: string;
}

function decode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text; // A stray % is part of the name.
  }
}

/** `target` as seen from the folder of `fromPath`; null when it climbs above the top. A leading "/" starts at the top. */
function resolvePath(fromPath: string, target: string): string | null {
  const parts = target.startsWith("/") ? [] : fromPath.split("/").slice(0, -1);
  for (const step of target.split("/")) {
    if (step === "" || step === ".") continue;
    if (step !== "..") parts.push(step);
    else if (parts.pop() === undefined) return null;
  }
  return parts.join("/");
}

const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/");

export function resolveDocLink(href: string | undefined, { fromPath, nodes, githubRepo, branch }: LinkContext): DocLink {
  if (!href) return { kind: "none" };
  if (/^(https?:|mailto:)/i.test(href)) return { kind: "external", url: href };
  if (href.startsWith("#")) return { kind: "section", anchor: href.slice(1) };
  // Any other scheme, or a host without one, is not a path in the repo.
  if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith("//")) return { kind: "none" };
  const [, target, anchor] = /^([^?#]*)(?:\?[^#]*)?(?:#(.*))?$/.exec(href) ?? [];
  const path = target ? resolvePath(fromPath, decode(target)) : null;
  if (!path) return { kind: "none" };
  const folderReadme = `${path}/readme.md`.toLowerCase();
  const node = nodes?.find((n) => n.path === path) ?? nodes?.find((n) => n.path.toLowerCase() === folderReadme);
  if (node) return { kind: "doc", docId: node.doc_id, anchor: anchor || undefined };
  if (!githubRepo) return { kind: "none" };
  return { kind: "external", url: `https://github.com/${githubRepo}/blob/${encodePath(branch)}/${encodePath(path)}${anchor ? `#${anchor}` : ""}` };
}
