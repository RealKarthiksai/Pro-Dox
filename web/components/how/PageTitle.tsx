"use client";

import { usePageTitle } from "@/lib/title";

/** Lets a server page set the tab title. */
export function PageTitle({ title }: { title: string }) {
  usePageTitle(title);
  return null;
}
