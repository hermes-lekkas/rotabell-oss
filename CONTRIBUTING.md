<!-- SPDX-License-Identifier: AGPL-3.0-only -->

# Contributing to Rotabell

Use the Node 24 version in `.node-version`, npm, and a disposable PostgreSQL 17 database. Check `docs/STATUS.md` and the current phase plan before starting.

```sh
npm ci
npm run lint
npm run typecheck
npm test
export ROTABELL_TEST_DATABASE_URL='postgresql://rotabell:rotabell-dev@127.0.0.1:5432/rotabell_test'
npm run test:integration
npm audit
```

The integration suite creates and drops Rotabell tables in the configured test database. Use an empty database dedicated to testing. Use `DATABASE_URL` for the running app and see `.env.example` for configuration.

The app applies migrations at startup. To run them directly after `npm run build`, set the database environment variables and run `npm run db:migrate`. On a disposable database, `npm run db:rollback -- --confirm` rolls back the latest migration and can delete its data.

Run `npm run scenario:engine` with `ROTABELL_TEST_DATABASE_URL` set to exercise three escalation steps and acknowledgement over HTTP. The script provisions its own rotation, policy, and service and uses a recording channel with an injectable clock.

Keep pull requests around 400 changed lines when practical. Include tests and their output. Write engine behavior tests before implementing changes, use an injectable clock, and test database concurrency against PostgreSQL. Pin new dependencies and update the lockfile. Add the SPDX header `AGPL-3.0-only` where a file format accepts comments. Keep credentials and live webhook URLs out of Git and test output.
