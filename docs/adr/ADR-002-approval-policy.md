---
id: ADR-002
type: adr
title: Approve agent, importer and human writes by default, with optional required human approval
status: approved
owner: prodox-team
version: 1
topics: [approval, agents]
decision: Agent, importer and human writes are approved by default and land in Git with provenance; a per-project setting require_human_approval makes them wait for a human reviewer.
---
# Approve agent, importer and human writes by default, with optional required human approval

## Context

Waiting for a person to approve every agent edit and every generated document slowed small teams down, while regulated teams still need a human gate (plan decision D-09).

## Decision

Agent, importer and human writes are approved by default and land in Git with provenance; a per-project setting require_human_approval makes them wait for a human reviewer.

Agents still never approve, reject, transition documents or change settings. Only org admins and owners change the setting. Human proposals follow the same policy: approved on save by default (trust stays `human`), and waiting for a reviewer when require_human_approval is on.

## Consequences

Auto-approved agent docs carry trust `agent` and generated docs carry trust `generated`, so readers can tell them from human-reviewed docs. A proposal approved after its document changed is 3-way merged onto the newer version; when the edits overlap it is refused with a conflict instead of overwriting.

If an auto-approval fails after the proposal is stored (for example the Git branch cannot be written), the proposal stays pending in the review queue and the agent gets a warning saying it waits for a human reviewer. Nothing is lost and nothing is approved without a commit.

Auto-approved agent docs and generated docs do not satisfy the gap report; only human-reviewed documents do.
