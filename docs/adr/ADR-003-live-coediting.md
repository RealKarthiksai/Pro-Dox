---
id: ADR-003
type: adr
title: Live co-editing with Yjs that saves through proposals
status: approved
owner: prodox-team
version: 1
topics: [editing, collaboration, local-first]
decision: People who may propose edit a document together in a Yjs room served by pycrdt-websocket, and the merged text is saved through the existing proposal path; agents keep proposing and their commits are merged into open rooms.
---
# Live co-editing with Yjs that saves through proposals

## Context

Plan decision D-11: two or more people must be able to edit one document at the same time, see each other's text and cursors, and lose nothing. Git stays the source of truth and every change still goes through review. It must run fully locally with no paid service.

## Decision

People who may propose edit a document together in a Yjs room served by pycrdt-websocket, and the merged text is saved through the existing proposal path; agents keep proposing and their commits are merged into open rooms.

- The editor is CodeMirror over the raw Markdown with front matter (one `Y.Text` named `content`), so Git gets exactly what was typed.
- A room exists per org, project, branch and document while at least one person is connected. Only humans with `propose` join; viewers and agent tokens are refused (close code 4403).
- The browser gets a short-lived HMAC ticket (10 minutes) over a bearer-authenticated request, because a browser cannot send an `Authorization` header on a WebSocket.
- A room starts from a deterministic seed of the committed document (fixed client id from the room and version), so a client that reconnects to a reopened room at the same version merges without duplicating text. A client whose seed no longer matches is closed with 4409 and reopens the editor.
- "Propose change" sends the room text to `agents.propose`. The server keeps the room state per pending proposal; when that proposal is approved, the state joins the server's copy of the committed history first, and only the remaining difference (status and version lines, or another person's commit) is applied to the room.
- A poller merges commits made while people are editing (agent proposals, approvals, Git syncs) into open rooms as character edits, so they appear live without overwriting anyone.

## Consequences

- Unsaved text is lost when the last editor leaves or the server restarts; the editor warns before the page is closed with unsaved changes. Persisting drafts is out of scope.
- Co-editing is installed by `prodox serve`. A bare `uvicorn prodox.api:app` serves the REST API without co-editing.
- Rooms live in one server process; running several API processes would need a shared Yjs store, which this MVP does not have.
