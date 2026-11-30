"use client";

import { BookOpenText } from "lucide-react";
import { motion } from "motion/react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

const NAV = [
  { href: "/home", label: "Repos", active: (p: string) => p.startsWith("/home") || p.startsWith("/p/") },
  { href: "/how-it-works", label: "How it works", active: (p: string) => p.startsWith("/how-it-works") },
];

/** The top bar: logo, global links, then the page's own centre and right-hand controls. */
export function AppHeader({ left, children, right, below }: { left?: ReactNode; children?: ReactNode; right?: ReactNode; below?: ReactNode }) {
  const pathname = usePathname();
  return (
    <header className="sticky top-0 z-30 border-b bg-background">
      <div className="flex h-14 items-center gap-2 px-3 md:px-4">
        {left}
        <Link href="/home" aria-label="Pro-Dox home" className="flex size-11 items-center justify-center gap-2 font-bold text-foreground sm:size-auto">
          <BookOpenText aria-hidden="true" className="size-5 text-primary" />
          <span className="hidden sm:inline">Pro-Dox</span>
        </Link>
        <nav aria-label="Main" className={cn("items-center gap-1", children ? "hidden md:flex" : "flex")}>
          {NAV.map((item) => {
            const active = item.active(pathname);
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={cn("relative flex min-h-11 items-center rounded-md px-3 py-1.5 text-sm md:min-h-0 font-medium", active ? "text-foreground" : "text-muted-foreground hover:text-foreground")}
              >
                {active && <motion.span layoutId="nav-pill" className="absolute inset-0 rounded-md bg-accent" transition={{ type: "spring", stiffness: 500, damping: 40 }} />}
                <span className="relative">{item.label}</span>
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
