<!-- SPDX-License-Identifier: AGPL-3.0-only -->

# Phase 1 · Escalation engine

## Assumptions

- PostgreSQL is the source of truth for incidents, state transitions, and due actions. Every operation receives an organization scope and tests can supply a clock.
- Rotations advance by calendar days at the schedule's local handoff time. Overlapping layers page the distinct on-call users. An active override replaces all layers. Where overrides overlap, the most recently created override wins, with its ID breaking an exact tie.
- Alert sources provide a stable event ID and an event timestamp. Older events are stored for audit and preserve the current incident state. A resolution wins a same-time tie. Each incident snapshots the ordered policy at trigger time and looks up the current on-call users when its step runs.
- Acknowledgement stops the current escalation. An optional timeout resumes from step one as a new generation. A policy runs its ordered steps, configured repeats, then its fallback once.
- Phase 1 exercises a delivery adapter with idempotent sends. The engine passes a stable key per notification and contact. Phase 2 must address provider-specific ambiguity when adapting live channels.

## Work sequence

1. Write tests for DST and handoffs, including overrides and simultaneous layers. Implement the schedule resolver.
2. Write PostgreSQL tests for deduplication, event ordering, incident state changes, and burst ingest. Implement atomic ingest, transitions, and the timeline.
3. Write worker tests for restarts, competing ticks, acknowledgement and resolve races, and delivery retry and fallback. Implement pending actions, escalation policy execution, and delivery via the channel interface.
4. Add a bearer-protected headless control API, a separately authenticated scheduler endpoint, and an in-process tick loop. Run a scripted three-step escalation through the API on PostgreSQL.
5. Run the full CI workflow and dependency audit, then record the checklist and next phase in `docs/STATUS.md`.

## Verification

- Run `npm test` and the real PostgreSQL integration suite from CI.
- Run the scripted three-step scenario through HTTP with an injectable clock, then acknowledge and confirm no further page is sent.
