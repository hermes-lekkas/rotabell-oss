<!-- SPDX-License-Identifier: AGPL-3.0-only -->

# Migrate from Grafana OnCall OSS

1. Create the target organization and team in Rotabell. Add each responder with the same email address used by the source.
2. Save your Grafana OnCall exports. Use the `results` arrays from `/api/v1/users/`, `/api/v1/schedules/`, `/api/v1/on_call_shifts/`, `/api/v1/escalation_chains/`, and `/api/v1/escalation_policies/`. Combine all pages into the top-level arrays `users`, `schedules`, `shifts`, `chains`, and `steps`. The `users` array must map source `id` values to email addresses.
3. Build Rotabell. Set `DATABASE_URL` for the target database and preview the import with the organization and team UUIDs.

```sh
npm run build
npm run import:oncall -- grafana-oncall export.json "$ROTABELL_ORG_ID" "$ROTABELL_TEAM_ID"
```

4. Review the warnings. Repeat the command with `--apply` to create the supported configurations in the selected team. The importer skips names that already exist in that team.
5. Compare coverage in the schedule editor. Review each policy, add a fallback if needed, attach the policy to a service, and send a test alert before redirecting production webhooks.

The importer supports one uninterrupted daily or weekly rolling rotation per calendar schedule with the same number of responders in each slot. Policies can contain user notifications, current on-call notifications, and waits after a notification. It reports skipped schedules and chains, including unsupported steps, restrictions, and calendar overrides. Rotabell stops after the imported steps unless you add a fallback. The sample is in `test/fixtures/grafana-oncall.json`.

[Grafana OnCall API source documentation](https://github.com/grafana/oncall/tree/dev/docs/sources/oncall-api-reference)
