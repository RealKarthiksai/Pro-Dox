"use client";

import { useEffect, useRef, useState } from "react";
import { basicSetup } from "codemirror";
import { markdown } from "@codemirror/lang-markdown";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { yCollab } from "y-codemirror.next";
import { WebsocketProvider } from "y-websocket";
import * as Y from "yjs";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api } from "@/lib/api";
import { useIsland } from "@/lib/island";
import { displayName, friendlyError, LABELS } from "@/lib/labels";
import { CLOSE_MESSAGES, fetchTicket, roomName, saveRoom, TICKET_REFRESH_MS, userColor, WS_BASE, type SavedProposal } from "@/lib/collab";
import { ChangeCheck } from "./repo/ChangeCheck";

interface Props {
  projectId: string;
  docId: string;
  branch: string;
  onProposed: (proposal: SavedProposal) => void;
  onClose: () => void;
  /** The saved text, to show what changed. */
  original: string;
  /** What saving does, shown above the button. */
  note: string;
  /** The button's wording when saves go live without review. */
  saveLabel?: string;
}

interface Peer {
  id: number;
  name: string;
  color: string;
}

const theme = EditorView.theme({
  "&": { minHeight: "360px", fontSize: "15px" },
  ".cm-scroller": { fontFamily: "var(--font-mono)", lineHeight: "1.6" },
  ".cm-content": { caretColor: "var(--foreground)", padding: "12px 0" },
  // The kit's syntax colours are made for white paper: dark on dark otherwise. Weight and slant stay.
  ".cm-line span[class^='ͼ']": { color: "inherit", textDecoration: "none" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--foreground)" },
  ".cm-gutters": { backgroundColor: "transparent", color: "var(--muted-foreground)", border: "none" },
  ".cm-activeLine, .cm-activeLineGutter": { backgroundColor: "color-mix(in srgb, var(--muted) 60%, transparent)" },
  ".cm-selectionBackground, &.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground": { backgroundColor: "color-mix(in srgb, var(--foreground) 22%, transparent)" },
  "&.cm-focused": { outline: "none" },
});

/** Live Markdown editor: everyone in the room types into one Y.Text; "Propose change" saves the merged text. */
export function LiveEditor({ projectId, docId, branch, onProposed, onClose, original, note, saveLabel }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const ydocRef = useRef<Y.Doc | null>(null);
  const [connected, setConnected] = useState(false);
  const [ready, setReady] = useState(false);
  const [fatal, setFatal] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [peers, setPeers] = useState<Peer[]>([]);
  const [rationale, setRationale] = useState("");
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState<Y.Text | null>(null);
  const { hide, show } = useIsland();

  useEffect(() => {
    hide("editing");
    return () => show("editing");
  }, [hide, show]);

  useEffect(() => {
    let cancelled = false;
    let provider: WebsocketProvider | null = null;
    let view: EditorView | null = null;
    let refresh: number | undefined;
    let retries = 0;
    const ydoc = new Y.Doc();
    ydocRef.current = ydoc;
    const ytext = ydoc.getText("content");
    const editable = new Compartment();

    ytext.observe((_event, tr) => {
      if (tr.local) setDirty(true);
    });

    (async () => {
      try {
        const [ticket, me] = await Promise.all([fetchTicket(projectId, docId, branch), api<{ actor: string }>("/api/me")]);
        if (cancelled) return;
        const p = new WebsocketProvider(WS_BASE, roomName(projectId, docId), ydoc, {
          params: { branch, ticket: ticket.ticket, seed: ticket.seed },
          disableBc: true,
        });
        provider = p;
        const name = me.actor.split("@")[0] || me.actor;
        p.awareness.setLocalStateField("user", { name, ...userColor(name) });
        p.awareness.on("change", () => {
          const others: Peer[] = [];
          p.awareness.getStates().forEach((s, clientId) => {
            const user = (s as { user?: Peer }).user;
            if (clientId !== ydoc.clientID && user) others.push({ id: clientId, name: user.name, color: user.color });
          });
          setPeers(others);
        });
        p.on("status", ({ status }) => setConnected(status === "connected"));
        const endSession = (message: string) => {
          setFatal(message);
          view?.dispatch({ effects: editable.reconfigure([EditorState.readOnly.of(true), EditorView.editable.of(false)]) });
        };
        p.on("closed", ({ code }) => {
          if (code === 4401 && retries < 2) {
            // The ticket expired (laptop slept, tab throttled): y-websocket stops on 44xx, so renew it and reconnect.
            retries++;
            fetchTicket(projectId, docId, branch)
              .then((t) => {
                if (cancelled) return;
                p.params.ticket = t.ticket;
                p.params.seed = t.seed;
                p.connect();
              })
              .catch((e: Error) => endSession(e.message));
            return;
          }
          endSession(CLOSE_MESSAGES[code] ?? `The editing session ended (code ${code}).`);
        });
        p.on("sync", (synced) => {
          if (synced) retries = 0;
          if (!synced || view || cancelled || !host.current) return;
          view = new EditorView({
            parent: host.current,
            state: EditorState.create({
              doc: ytext.toString(),
              extensions: [
                basicSetup,
                // Without underlined headings, the last line of a header block ("---" below it) is not shown as one.
                markdown({ extensions: [{ remove: ["SetextHeading"] }] }),
                theme,
                // Wrapped lines never scroll sideways: a scrollable region without its own focus stop fails axe.
                EditorView.lineWrapping,
                editable.of([]),
                yCollab(ytext, p.awareness, { undoManager: new Y.UndoManager(ytext) }),
                EditorView.contentAttributes.of({ "aria-label": LABELS.editor }),
              ],
            }),
          });
          setText(ytext);
          setReady(true);
        });
        refresh = window.setInterval(() => {
          fetchTicket(projectId, docId, branch)
            .then((t) => { p.params.ticket = t.ticket; })
            .catch((e: Error) => setError(`Could not renew the editing session: ${e.message}`));
        }, TICKET_REFRESH_MS);
      } catch (e) {
        if (!cancelled) setFatal(friendlyError(e));
      }
    })();

    return () => {
      cancelled = true;
      window.clearInterval(refresh);
      view?.destroy();
      provider?.destroy();
      ydoc.destroy();
      ydocRef.current = null;
    };
  }, [projectId, docId, branch]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const propose = async () => {
    const ydoc = ydocRef.current;
    if (!ydoc) return;
    setBusy(true);
    setError(null);
    try {
      const r = await saveRoom(projectId, docId, branch, rationale || "Edited in the reader", Y.encodeStateAsUpdate(ydoc));
      setDirty(false);
      onProposed(r);
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setBusy(false);
    }
  };

  const close = () => {
    if (dirty && !window.confirm("Close the editor? Text that was not proposed is lost when the last editor leaves.")) return;
    onClose();
  };

  return (
    <section className="mt-6 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
        <span className="font-medium text-foreground">{LABELS.editor}</span>
        <span aria-live="polite">
          {fatal ? "Read only" : !ready ? "Connecting" : connected ? "Live: changes are shared as you type" : "Reconnecting"}
          {peers.length > 0 && <> · Also editing: {peers.map((p) => <span key={p.id} style={{ color: p.color }}>{displayName(p.name)} </span>)}</>}
        </span>
      </div>
      {fatal && <p role="alert" className="text-sm text-destructive">{fatal}</p>}
      <div ref={host} className="min-h-[360px] overflow-hidden rounded-lg border border-input bg-card focus-within:border-foreground" />
      <div className="grid gap-2">
        <Label htmlFor="why">{LABELS.rationale}</Label>
        <Input id="why" value={rationale} onChange={(e) => setRationale(e.target.value)} placeholder="For example: fixed the retry limit" />
      </div>
      {text && <ChangeCheck original={original} text={text} />}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <p className="text-sm text-muted-foreground">{note}</p>
      <div className="flex flex-wrap gap-2">
        <Button onClick={propose} disabled={busy || !ready || fatal !== null}>{busy ? (saveLabel === "Save" ? "Saving" : "Sending") : saveLabel ?? "Send for review"}</Button>
        <Button variant="outline" onClick={close}>Close editor</Button>
      </div>
    </section>
  );
}
