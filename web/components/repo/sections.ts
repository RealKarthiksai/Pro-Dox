import { anchorOf } from "@/lib/labels";

/** One heading of a doc with everything below it, up to the next heading of the same or a higher level. */
export interface Section { level: number; text: string; id: string; source: string; tokens: number }

const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;

/** A heading as it is shown: without code ticks, emphasis stars and link targets. */
export const headingText = (heading: string) => heading.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[`*]/g, "");

/** The sections of a Markdown body. Skips headings inside code fences, like the server's outline. */
function sectionsOf(body: string): Section[] {
  const lines = body.split(/\r?\n/);
  const found: { level: number; text: string; line: number }[] = [];
  let inFence = false;
  lines.forEach((line, i) => {
    if (line.trimStart().startsWith("```")) inFence = !inFence;
    const m = inFence ? null : HEADING.exec(line);
    if (m) found.push({ level: m[1].length, text: headingText(m[2]), line: i });
  });
  return found.map(({ level, text, line }, i) => {
    const end = found.slice(i + 1).find((h) => h.level <= level)?.line ?? lines.length;
    const source = lines.slice(line, end).join("\n").trim();
    // 4 characters is about 1 token, the estimate used everywhere else.
    return { level, text, id: anchorOf(text), source, tokens: Math.floor(source.length / 4) };
  });
}

/** The sections a reader jumps between; the level-1 heading is the doc itself. */
export const listedSections = (body: string): Section[] => sectionsOf(body).filter((s) => s.level === 2 || s.level === 3);
