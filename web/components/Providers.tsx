"use client";

import { MotionConfig } from "motion/react";
import type { ReactNode } from "react";
import { Island } from "@/components/island/Island";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { IslandProvider } from "@/lib/island";

export function Providers({ children }: { children: ReactNode }) {
  return (
    <MotionConfig reducedMotion="user">
      <TooltipProvider>
        <IslandProvider>
          {children}
          <Island />
        </IslandProvider>
      </TooltipProvider>
      <Toaster position="top-center" closeButton />
    </MotionConfig>
  );
}
