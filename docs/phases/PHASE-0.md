<!-- SPDX-License-Identifier: AGPL-3.0-only -->

# Phase 0 · Foundations

## Scope

Set up the repository, a runnable Node 22 and Fastify process, PostgreSQL, reversible migrations, and pull request checks. The core schema will support Phase 1, with escalation behavior implemented and tested in that phase.

## Assumptions

- The workspace starts empty. Use `main` as the base branch and keep any GitHub staging repository private before the launch checkpoint.
- PostgreSQL 17 is the initial supported major. A fresh Compose install uses a local development database and can be reset independently of other projects.
- `/healthz` reports that the process can query its database. Tick freshness becomes part of health in Phase 4.
- Store real database configuration outside Git. Compose can boot with its documented local defaults. All incident times will be stored as `timestamptz` and schedules will carry an IANA timezone.

## Work sequence

1. Establish AGPL licensing and contribution rules. Add the Node project, lint, type checking, and unit tests.
2. Add the initial schema, migrations, and tests for a fresh database and rollback.
3. Package the application and Postgres in Compose. Make CI run the test suite, build the image, and smoke-test the Compose stack.
4. Open a trivial pull request, record the check output and audit result, and update the status and decision records before moving on.

## Verification

- Start the stack with `docker compose up` and check for HTTP 200 on `/healthz`.
- Verify the complete CI workflow on a trivial pull request.
- Apply and roll back the core schema on an isolated PostgreSQL database, then apply it again.
- Run the dependency audit and record the results in `docs/STATUS.md`.
