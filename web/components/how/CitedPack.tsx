"use client";

/** What the agent receives: a cited passage, and a reminder that Pro-Dox writes no answers. */
export function CitedPack() {
  return (
    <div className="space-y-3">
      <div className="rounded-lg border bg-card p-4 text-sm">
        <p className="font-semibold">
          [1] Setup &gt; Install &gt; Windows <span className="ml-2 text-xs font-normal text-muted-foreground">README.md · Checked</span>
        </p>
        <p className="mt-2 text-muted-foreground">Run the installer, then open a new terminal and check that the command works.</p>
      </div>
      <p className="text-sm">
        Your agent&apos;s AI writes the answer and cites [1]. Pro-Dox ships no AI model and never invents text.
      </p>
    </div>
  );
}
