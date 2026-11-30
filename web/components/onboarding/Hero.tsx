"use client";

import { Bot, FolderGit2, GitBranch } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { EASE } from "@/lib/motion";

const RetrievalDiagram = dynamic(() => import("@/components/how/RetrievalDiagram").then((m) => m.RetrievalDiagram), { ssr: false });

const STEPS = [
  { icon: GitBranch, title: "Sign in with GitHub", text: "Pro-Dox sees the repos you choose." },
  { icon: FolderGit2, title: "Pick a repo", text: "Its docs are copied here and made easy to read." },
  { icon: Bot, title: "Connect your agent", text: "Claude Code or Cursor searches them for you." },
];

export function Hero() {
  const reduce = useReducedMotion();
  return (
    <div className="min-w-0 space-y-8">
      <div className="space-y-3">
        <h1 className="text-gradient text-5xl font-bold tracking-tight sm:text-6xl">Pro-Dox</h1>
        <p className="max-w-md text-lg text-muted-foreground">Your repo&apos;s docs, easy to read for you and easy to search for your AI agent.</p>
      </div>

      <ol aria-label="How it works in three steps" className="relative grid gap-5">
        <motion.span
          aria-hidden="true"
          className="absolute top-5 bottom-5 left-5 w-px origin-top bg-gradient-to-b from-primary/60 to-primary/10"
          initial={reduce ? false : { scaleY: 0 }}
          animate={{ scaleY: 1 }}
          transition={{ duration: 0.4, ease: EASE, delay: 0.2 }}
        />
        {STEPS.map(({ icon: Icon, title, text }, i) => (
          <motion.li
            key={title}
            className="relative flex items-start gap-4"
            initial={reduce ? false : { opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.4, ease: EASE, delay: 0.1 + i * 0.12 }}
          >
            <span className="relative z-10 flex size-10 shrink-0 items-center justify-center rounded-full border bg-background text-primary shadow-sm">
              <Icon aria-hidden="true" className="size-5" />
            </span>
            <span className="pt-0.5">
              <span className="block font-semibold">{i + 1}. {title}</span>
              <span className="block text-sm text-muted-foreground">{text}</span>
            </span>
          </motion.li>
        ))}
      </ol>

      <div className="space-y-2">
        <RetrievalDiagram compact />
        <Link href="/how-it-works" className="text-sm font-medium underline underline-offset-4">How it works</Link>
      </div>
    </div>
  );
}
