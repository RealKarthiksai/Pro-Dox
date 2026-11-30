"use client";

import { useEffect } from "react";

/** Sets the browser tab title to "<page> - Pro-Dox"; pages here are client components, so metadata exports are not available. */
export function usePageTitle(page?: string | null) {
  useEffect(() => {
    document.title = page ? `${page} - Pro-Dox` : "Pro-Dox";
  }, [page]);
}
