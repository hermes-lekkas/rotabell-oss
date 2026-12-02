<!-- SPDX-License-Identifier: AGPL-3.0-only -->

# Migrate from Opsgenie

1. Create the target organization and team in Rotabell. Add responders with their Opsgenie email addresses.
2. Save each schedule with its expanded rotations from the Schedule API. Save complete rules and repeat settings from the Escalation API. Combine the resource objects from the `data` fields into `schedules` and `escalations` arrays. Include an optional `users` array mapping source `id` to `username` or `email` when a notification or rotation only identifies a user by ID.
3. Build Rotabell. Set `DATABASE_URL` for the target database and preview the import with the organization and team UUIDs.

```sh
npm run build
npm run import:oncall -- opsgenie export.json "$ROTABELL_ORG_ID" "$ROTABELL_TEAM_ID"
```

4. Review the warnings and rerun with `--apply`. Check the imported schedules and policies in the selected team before attaching them to a service. Add a fallback if needed.
5. Trigger, acknowledge, and resolve a test incident in Rotabell before switching the source webhooks.

The importer supports enabled daily and weekly user rotations and default notifications for unacknowledged alerts, with an immediate first notification. It groups rules with the same delay and supports simple repeats. Restricted hours, finished rotations, overrides, advanced recipients, and repeat actions that reset or close alerts require manual review. The sample is in `test/fixtures/opsgenie.json`.

[Opsgenie Schedule API](https://docs.opsgenie.com/docs/schedule-api), [Escalation API](https://docs.opsgenie.com/docs/escalation-api)
