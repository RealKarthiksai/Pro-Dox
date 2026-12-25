"use client";

import { usePathname } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { getToken, type Me, type Project } from "./api";

export type IslandMode = "find" | "ask";
export interface IslandScope { project: Project; branch: string; me: Me }

interface IslandActions {
  /** With a `query`, the island opens on it. */
  openIsland(mode: IslandMode, o?: { instant?: boolean; query?: string }): void;
  hide(reason: string): void;
  show(reason: string): void;
}

interface IslandView {
  open: boolean;
  mode: IslandMode;
  /** Opened or closed from the keyboard, or left for another page: no animation. */
  instant: boolean;
  query: string;
  /** Goes up each time it opens, so every opening starts fresh. */
  turn: number;
}

interface IslandState extends IslandView {
  setMode(mode: IslandMode): void;
  close(o: { instant: boolean }): void;
  /** What had focus when the island opened, if it is still there to take it back. */
  opener(): HTMLElement | null;
  /** Signed in and not on the welcome page. */
  available: boolean;
  /** Some screen asked for the pill to stay out of the way (Ctrl+K still works). */
  hidden: boolean;
  /** Why the pill is hidden: one entry per screen part that asked. */
  reasons: readonly string[];
  scope: IslandScope | null;
}

const CLOSED: IslandView = { open: false, mode: "find", instant: false, query: "", turn: 0 };

// Actions, scope setter and state are separate contexts, so calling `useIsland` never re-renders a page when the island opens.
const ActionsContext = createContext<IslandActions | null>(null);
const ScopeContext = createContext<((scope: IslandScope | null) => void) | null>(null);
const StateContext = createContext<IslandState | null>(null);

function must<T>(value: T | null): T {
  if (value === null) throw new Error("IslandProvider is missing");
  return value;
}

const otherDialogOpen = () => document.querySelector('[role="dialog"][data-open], [role="alertdialog"][data-open]') !== null;

export function IslandProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const [available, setAvailable] = useState(false);
  const [view, setView] = useState<IslandView>(CLOSED);
  const [reasons, setReasons] = useState<readonly string[]>([]);
  const [scope, setScope] = useState<IslandScope | null>(null);
  const openedFrom = useRef<Element | null>(null);

  // The token lives in localStorage; signing in or out always changes the route too.
  useEffect(() => setAvailable(pathname !== "/" && getToken() !== null), [pathname]);

  const actions = useMemo<IslandActions>(() => ({
    openIsland: (mode, o) => {
      openedFrom.current = document.activeElement;
      setView((v) => ({ open: true, mode, instant: o?.instant ?? false, query: o?.query ?? "", turn: v.turn + 1 }));
    },
    hide: (reason) => setReasons((r) => (r.includes(reason) ? r : [...r, reason])),
    show: (reason) => setReasons((r) => (r.includes(reason) ? r.filter((x) => x !== reason) : r)),
  }), []);

  const setMode = useCallback((mode: IslandMode) => setView((v) => ({ ...v, mode })), []);
  const close = useCallback(({ instant }: { instant: boolean }) => setView((v) => (v.open ? { ...v, open: false, instant } : v)), []);
  const opener = useCallback(() => {
    const el = openedFrom.current;
    return el instanceof HTMLElement && el !== document.body && el.isConnected ? el : null;
  }, []);

  useEffect(() => close({ instant: true }), [pathname, close]);

  const isOpen = view.open;
  useEffect(() => {
    if (!available) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (isOpen) setMode("find");
        else if (!otherDialogOpen()) actions.openIsland("find", { instant: true });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [available, isOpen, actions, setMode]);

  const state = useMemo<IslandState>(
    () => ({ ...view, setMode, close, opener, available, hidden: reasons.length > 0, reasons, scope }),
    [view, setMode, close, opener, available, reasons, scope],
  );

  return (
    <ActionsContext.Provider value={actions}>
      <ScopeContext.Provider value={setScope}>
        <StateContext.Provider value={state}>{children}</StateContext.Provider>
      </ScopeContext.Provider>
    </ActionsContext.Provider>
  );
}

export function useIsland(): IslandActions {
  return must(useContext(ActionsContext));
}

/** For the island itself. */
export function useIslandState(): IslandState {
  return must(useContext(StateContext));
}

/** While the calling page is mounted, the island searches this project. */
export function useIslandScope(scope: IslandScope | null): void {
  const setScope = must(useContext(ScopeContext));
  const project = scope?.project;
  const branch = scope?.branch;
  const me = scope?.me;
  useEffect(() => {
    if (!project || branch === undefined || !me) return;
    setScope({ project, branch, me });
    return () => setScope(null);
  }, [project, branch, me, setScope]);
}
