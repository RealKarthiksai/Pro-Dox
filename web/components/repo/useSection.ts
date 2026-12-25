import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";

function sectionInAddress(): string | null {
  const hash = window.location.hash.slice(1);
  try {
    return decodeURIComponent(hash) || null;
  } catch {
    return hash; // A hand-typed address with a stray "%".
  }
}

/** The section in the address. It follows both ways of getting there: plain "#section" links and links that open a doc at one. */
export function useSection(): string | null {
  // A link that changes only "#section" is pushed without a hashchange event, but this is then a new object.
  const params = useSearchParams();
  const [section, setSection] = useState<string | null>(null);
  useEffect(() => {
    const read = () => setSection(sectionInAddress());
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, [params]);
  return section;
}
