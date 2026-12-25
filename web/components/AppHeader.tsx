"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { Mark } from "@/components/Mark";
import { cn } from "@/lib/utils";

const NAV = [
  { href: "/home", label: "Repos", active: (p: string) => p.startsWith("/home") || p.startsWith("/p/") },
  { href: "/how-it-works", label: "How it works", active: (p: string) => p.startsWith("/how-it-works") },
];

/** Classes for one pill in a bar of links; the current one is filled. */
export const navPill = (active: boolean) =>
  cn("flex min-h-11 shrink-0 items-center rounded-full px-4 text-sm font-medium transition-colors outline-offset-[-3px]!", active ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-accent hover:text-foreground");

/** The top bar: logo, global links, then the page's own centre and right-hand controls. With `below`, it spans the project layout. */
export function AppHeader({ left, children, right, below }: { left?: ReactNode; children?: ReactNode; right?: ReactNode; below?: ReactNode }) {
  const pathname = usePathname();
  return (
    <header className="sticky top-0 z-30 bg-background">
      <div className={cn("flex h-16 items-center gap-2 px-4 md:px-6", !below && "mx-auto max-w-[1240px]")}>
        {left}
        <Link href="/home" aria-label="Pro-Dox home" className="flex h-11 min-w-11 items-center justify-center gap-2 rounded-full font-display text-lg font-bold tracking-tight sm:pr-3">
          <Mark className="size-7" />
          <span className="hidden sm:inline">Pro-Dox</span>
        </Link>
        <nav aria-label="Main" className={cn("items-center gap-1", children ? "hidden md:flex" : "flex")}>
          {NAV.map((item) => {
            const active = item.active(pathname);
            return (
              <Link key={item.href} href={item.href} aria-current={active ? "page" : undefined} className={navPill(active)}>
                {item.label}
              </Link>
            );
          })}
        </nav>
        {children}
        {right && <div className="ml-auto flex items-center gap-2">{right}</div>}
      </div>
      {below}
    </header>
  );
}
