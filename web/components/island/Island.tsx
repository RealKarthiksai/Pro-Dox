"use client";

import { Dialog } from "@base-ui/react/dialog";
import { Search } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ComponentType, type CSSProperties } from "react";
import { useIsland, useIslandState, type IslandMode } from "@/lib/island";
import { cn } from "@/lib/utils";

const MODES: { mode: IslandMode; label: string }[] = [{ mode: "find", label: "Find files" }, { mode: "ask", label: "Ask" }];

/** How much of the window's bottom a phone's on-screen keyboard covers. */
function useKeyboardInset(open: boolean): number {
  const [inset, setInset] = useState(0);
  useEffect(() => {
    const view = window.visualViewport;
    if (!open || !view) return;
    // Zooming in also shrinks the visual viewport; that is not a keyboard.
    const measure = () => setInset(view.scale > 1 ? 0 : Math.max(0, Math.round(window.innerHeight - view.height - view.offsetTop)));
    measure();
    view.addEventListener("resize", measure);
    view.addEventListener("scroll", measure);
    return () => {
      view.removeEventListener("resize", measure);
      view.removeEventListener("scroll", measure);
    };
  }, [open]);
  return inset;
}

/** The search pill at the bottom of every signed-in screen, and the panel it grows into. The panel's code loads when the browser is idle, or on first use. */
export function Island() {
  const { openIsland } = useIsland();
  const { available, hidden, open, mode, instant, turn, setMode, close, opener } = useIslandState();
  const pill = useRef<HTMLButtonElement>(null);
  const [Panel, setPanel] = useState<ComponentType | null>(null);
  const [failed, setFailed] = useState(false);
  const keyboard = useKeyboardInset(open);

  const load = useCallback(() => {
    setFailed(false);
    import("./IslandPanel").then((m) => setPanel(() => m.IslandPanel), () => setFailed(true));
  }, []);

  useEffect(() => { if (open) load(); }, [open, load]);

  useEffect(() => {
    if (!available) return;
    // Safari has no requestIdleCallback.
    if (typeof window.requestIdleCallback !== "function") {
      const timer = window.setTimeout(load, 1500);
      return () => window.clearTimeout(timer);
    }
    const id = window.requestIdleCallback(load);
    return () => window.cancelIdleCallback(id);
  }, [available, load]);

  if (!available) return null;
  return (
    <>
      <div className="island pointer-events-none fixed inset-x-4 bottom-[calc(1rem+env(safe-area-inset-bottom))] z-40 flex justify-center">
        {!hidden && (
          <button
            ref={pill}
            type="button"
            aria-haspopup="dialog"
            aria-expanded={open}
            onClick={(e) => openIsland("find", { instant: e.detail === 0 })}
            className="pointer-events-auto flex h-14 w-full items-center gap-3 rounded-full bg-primary px-6 font-medium text-primary-foreground shadow-float [transition:scale_120ms_var(--ease-out)] active:scale-97 sm:w-80"
          >
            <Search aria-hidden="true" className="size-5" />
            <span>Search or ask</span>
            <kbd aria-hidden="true" className="ml-auto hidden font-mono text-xs sm:inline">Ctrl K</kbd>
          </button>
        )}
      </div>
      <Dialog.Root open={open} onOpenChange={(next, e) => { if (!next) close({ instant: e.reason === "escape-key" }); }}>
        <Dialog.Portal>
          <Dialog.Backdrop
            className={cn(
              "fixed inset-0 z-50 bg-[rgb(22_23_17/.45)] data-ending-style:opacity-0 data-starting-style:opacity-0",
              !instant && "transition-opacity duration-200",
            )}
          />
          <Dialog.Popup
            finalFocus={() => opener() ?? pill.current ?? true}
            style={{ "--keyboard": `${keyboard}px` } as CSSProperties}
            className={cn(
              "fixed inset-x-4 bottom-[calc(1rem+env(safe-area-inset-bottom)+var(--keyboard))] z-50 mx-auto flex max-h-[min(72dvh,calc(100dvh-2rem-var(--keyboard)))] max-w-[720px] flex-col overflow-hidden rounded-[28px] bg-popover text-popover-foreground shadow-float ring-1 ring-border outline-none",
              // Cut to the pill's shape while closed; wider than the panel once open, so that its shadow shows.
              "[--cut:inset(calc(100%-56px)_0_0_round_28px)] sm:[--cut:inset(calc(100%-56px)_calc(50%-160px)_0_round_28px)] [clip-path:inset(-64px_round_28px)]",
              "data-ending-style:opacity-0 data-ending-style:[clip-path:var(--cut)] data-starting-style:opacity-0 data-starting-style:[clip-path:var(--cut)]",
              !instant && "[transition:clip-path_220ms_var(--ease-out),opacity_120ms_var(--ease-out)]",
              mode === "find" && "h-[640px]",
            )}
          >
            <Dialog.Title className="sr-only">Search</Dialog.Title>
            <Dialog.Description className="sr-only">Find a document, or ask for the passages your agent would read.</Dialog.Description>
            <div className="flex min-h-0 grow flex-col">
              {Panel ? <Panel key={turn} /> : (
                <p role={failed ? "alert" : "status"} className="p-6 text-sm text-muted-foreground">
                  {failed ? "Search didn't load. Close this and open it again." : "Loading search"}
                </p>
              )}
            </div>
            {/* The pill, grown to the panel's width. */}
            <div className="flex h-14 shrink-0 items-center justify-between gap-3 bg-primary px-1.5 text-primary-foreground [--ring:var(--primary-foreground)]">
              <p className="hidden pl-4 text-xs sm:block">{mode === "find" ? "Enter opens · arrows move · Esc closes" : "Enter finds passages · Esc closes"}</p>
              <div role="group" aria-label="Search mode" className="flex grow gap-1 sm:grow-0">
                {MODES.map((m) => (
                  <button
                    key={m.mode}
                    type="button"
                    aria-pressed={mode === m.mode}
                    onClick={() => setMode(m.mode)}
                    className="h-11 grow rounded-full px-5 text-sm font-medium outline-offset-[-3px]! [transition:scale_120ms_var(--ease-out)] active:scale-97 aria-pressed:bg-primary-foreground aria-pressed:text-primary sm:grow-0"
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </div>
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}
