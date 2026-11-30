---
{id: THREAT-001, type: threat, title: STRIDE threat model, status: draft, owner: prodox-team, version: 1}
---
# STRIDE threat model

## Threats

| Category | Threat | Mitigation |
| --- | --- | --- |
| Spoofing | A stolen bearer token is replayed | Tokens are hashed at rest and agent tokens expire in 30 days |
| Tampering | A document is edited without review | Agent writes are approved by policy only when the project does not set `require_human_approval`; otherwise a human reviewer approves. Every change is a Git commit with provenance and an audit row |
| Repudiation | An actor denies a change | The audit log is append-only |
| Information disclosure | One tenant reads another's documents | SQL views, server-side project checks and a post-checked index |
| Denial of service | A client floods the API | A per-token rate limit returns 429 |
| Elevation of privilege | An agent approves its own proposal | Agents can never approve, reject, transition or change `require_human_approval`; approval requires a human reviewer role and the setting an org admin |
