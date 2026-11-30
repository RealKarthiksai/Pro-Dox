---
id: ADR-001
type: adr
title: Run locally with swappable stand-ins
status: approved
owner: prodox-team
version: 1
topics: [architecture, local-first]
decision: Pro-Dox runs locally with SQLite, an in-process index and bearer tokens behind interfaces that match the planned Postgres, Qdrant and OpenFGA services.
---
# Run locally with swappable stand-ins

## Context

The MVP must run on one machine with no network and no API key.

## Decision

Pro-Dox runs locally with SQLite, an in-process index and bearer tokens behind interfaces that match the planned Postgres, Qdrant and OpenFGA services.

## Consequences

Tenant isolation is enforced by SQL views and server-side checks. Swapping a stand-in changes one module, not the API.
