const TERMS: [string, string][] = [
  ["STAIR", "A way of reading a document as a tree of titles, chapters and sections, so a passage keeps its place in the book."],
  ["RAG", "Retrieval-augmented generation: find the right passages first, then let an AI write its answer from them."],
  ["BM25", "A classic word-matching score: rare words that appear in a passage count for more."],
  ["Embedding", "A list of numbers that stands for a passage, so similar passages land close together. By default it is built from word forms; an optional embedding model makes it capture ideas."],
  ["Rerank", "A second look at the best few results to put the most useful one first."],
  ["Citation", "A numbered pointer such as [1] to the exact passage an answer came from."],
  ["Token", "The unit AI tools count text in. Pro-Dox estimates it: 4 characters is about 1 token."],
];

export function Glossary() {
  return (
    <dl className="divide-y border-t">
      {TERMS.map(([term, text]) => (
        <div key={term} className="px-4 py-3">
          <dt className="text-sm font-semibold">{term}</dt>
          <dd className="mt-1 text-sm text-muted-foreground">{text}</dd>
        </div>
      ))}
    </dl>
  );
}
