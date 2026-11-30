import { API, api } from "./api";

export interface CollabTicket {
  ticket: string;
  seed: string;
  ws_url_path: string;
}

export interface SavedProposal {
  id: string;
  warnings: string[];
  auto_approved?: boolean;
}

/** y-websocket appends `/${room}?${params}` to this on every connect. */
export const WS_BASE = API.replace(/^http/, "ws") + "/api/collab";

/** Tickets live 10 minutes on the server; refresh well before that so reconnects keep working. */
export const TICKET_REFRESH_MS = 5 * 60 * 1000;

/** Server close codes that end the session for good (y-websocket does not reconnect on 4400-4499). */
export const CLOSE_MESSAGES: Record<number, string> = {
  4401: "Your editing session expired. Close the editor and open it again.",
  4403: "You do not have permission to edit this document live.",
  4404: "This document no longer exists.",
  4409: "The document changed since you opened the editor. Close the editor and open it again.",
};

const collabPath = (projectId: string, docId: string) => `/api/projects/${projectId}/collab/${encodeURIComponent(docId)}`;

export const roomName = (projectId: string, docId: string) => `${projectId}/${encodeURIComponent(docId)}`;

export function fetchTicket(projectId: string, docId: string, branch: string): Promise<CollabTicket> {
  return api<CollabTicket>(`${collabPath(projectId, docId)}/ticket`, { method: "POST", body: { branch } });
}

/** Standard base64 of raw bytes; chunked so large documents do not overflow the argument limit. */
function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** `update` is this browser's full Yjs state, so text typed just before Save is saved even if the socket has not relayed it. */
export function saveRoom(projectId: string, docId: string, branch: string, rationale: string, update: Uint8Array): Promise<SavedProposal> {
  return api<SavedProposal>(`${collabPath(projectId, docId)}/save`, {
    method: "POST",
    body: { branch, rationale, update: toBase64(update) },
  });
}

const PALETTE = ["#1d4ed8", "#b91c1c", "#047857", "#7c3aed", "#b45309", "#be185d", "#0e7490"];

/** A stable cursor colour per person, so everyone sees the same colour for the same name. */
export function userColor(name: string): { color: string; colorLight: string } {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const color = PALETTE[h % PALETTE.length];
  return { color, colorLight: `${color}33` };
}
