import type { ProjectHit } from "@/lib/api";
import { sameText, type DocRef, type Lit } from "@/lib/brain";

/** A hit, the number of its doc, and the other docs with exactly the same text, which share the number. */
export interface HitCard { hit: ProjectHit; n: number; copies: ReturnType<typeof sameText> }

const docKey = (d: DocRef) => `${d.projectId}:${d.docId}`;
const refOf = (h: ProjectHit): DocRef => ({ projectId: h.project.id, docId: h.doc_id });
const refOfCopy = (c: HitCard["copies"][number]): DocRef => ({ projectId: c.project.id, docId: c.node.doc_id });

/** One card per hit, except that a text found in several docs shows once, at its best hit. Two hits in one doc share its number. */
export function cardsFor(hits: ProjectHit[]): HitCard[] {
  const numbers = new Map<string, number>();
  const repeats = new Set<string>();
  const cards: HitCard[] = [];
  for (const hit of hits) {
    const key = docKey(refOf(hit));
    if (repeats.has(key)) continue;
    const before = numbers.get(key);
    const copies = before === undefined ? sameText(hit.project.id, hit.doc_id) : [];
    const n = before ?? numbers.size + 1;
    numbers.set(key, n);
    for (const c of copies) repeats.add(docKey(refOfCopy(c)));
    cards.push({ hit, n, copies });
  }
  return cards;
}

/** The docs of the cards, copies included, each under its card's number. */
export function litFor(cards: HitCard[]): Lit[] {
  const lit = new Map<string, Lit>();
  for (const { hit, n, copies } of cards) {
    for (const d of [refOf(hit), ...copies.map(refOfCopy)]) lit.set(docKey(d), { ...d, n });
  }
  return [...lit.values()];
}
