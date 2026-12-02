<!-- SPDX-License-Identifier: AGPL-3.0-only -->

# Phase 3 · Dashboard and incident timeline

## Assumptions

- Fastify serves the built React and Vite application from the same origin as the API. Browser sessions are backed by PostgreSQL and use an HTTP-only cookie and a CSRF token for writes.
- A fresh instance starts with a setup wizard. First-run setup creates an organization, a team, and its owner. An operator can add a browser account to an existing headless organization with the admin API.
- The wizard configures a Telegram contact when a bot token is present in the environment. It creates a policy and service, displays a webhook URL once, and sends a test incident so delivery can be verified in the timeline.
- Rotabell's name is the only brand element in the UI. Domain and logo decisions remain with the human.

## Work sequence

1. Add transactional first-run setup, password-based sign-in, scoped browser sessions, and authenticated configuration reads and writes.
2. Build the dashboard and onboarding wizard and serve both from the application container.
3. Add rotation and override editing, policy steps and fallback, service and key controls, incident actions and timeline, and per-user notifications. Add the PWA manifest and web-push subscription flow.
4. Run the five-minute onboarding check in a clean browser and database. Verify the dashboard at desktop and mobile widths and run the complete CI workflow and dependency audit.

## Verification

- Measure time from startup to receipt of the onboarding test alert.
- Exercise all Phase 1 engine features from the browser, including editing a rotation and policy and recording acknowledgement or resolution in the timeline.
- Verify mobile layout, PWA registration, and the subscription flow where supported.
