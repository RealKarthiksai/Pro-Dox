const TERMS: [string, string][] = [
  ["STAIR", "A way of reading a document as a tree of titles, chapters and sections, so a passage keeps its place in the book."],
  ["RAG", "Retrieval-augmented generation: find the right passages first, then let an AI write its answer from them."],
  ["BM25", "A classic word-matching score: rare words that appear in a passage count for more."],
  ["Embedding", "A list of numbers that stands for a passage, so similar passages land close together. By default it is built from word forms; an optional embedding model makes it capture ideas."],
  ["Rerank", "A second look at the best few results to put the most useful one first."],
  ["Citation", "A numbered pointer such as [1] to the exact passage an answer came from."],
];

export function Glossary() {
  return (
    <div className="divide-y rounded-lg border">
      {TERMS.map(([term, text]) => (
        <details key={term} className="group px-4 py-3">
          <summary className="cursor-pointer text-sm font-semibold">{term}</summary>
          <p className="mt-2 text-sm text-muted-foreground">{text}</p>
        </details>
      ))}
    </div>
  );
}
