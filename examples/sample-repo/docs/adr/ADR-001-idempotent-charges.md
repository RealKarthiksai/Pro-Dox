---
id: ADR-001
type: adr
title: Use idempotency keys for charges
status: approved
owner: shop-team
version: 1
topics: [payments, idempotency]
decision: Every charge request carries an idempotency key and the server stores the first result.
---
# Use idempotency keys for charges

## Context

Network retries can send the same charge twice.

## Decision

Every charge request carries an idempotency key and the server stores the first result.

## Consequences

Clients must generate a key per invoice. The server keeps keys for 24 hours.
