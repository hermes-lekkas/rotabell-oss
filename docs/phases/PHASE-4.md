<!-- SPDX-License-Identifier: AGPL-3.0-only -->

# Phase 4 · Open-source launch readiness

## Assumptions

- Build launch materials and verification in the private repository. Domain purchase, trademark confirmation, logo selection, and public posts belong to the human checkpoint.
- Import documented export shapes into an existing Rotabell team. Report unsupported rules before applying a change. Verify imports against checked-in samples with synthetic names and IDs.
- Keep PostgreSQL as the only required service. Record worker health in PostgreSQL so every replica can see the last completed tick.

## Work sequence

1. Make `/healthz` report stale worker activity. Review bootstrap, authentication, rate limiting, secret handling, and public delivery input.
2. Add import adapters for Grafana OnCall and Opsgenie exports. Document supported mappings, preview results, and apply changes in a transaction.
3. Ship a rendered documentation site, complete the monitoring guides and backup instructions, and add a demo recording script.
4. Run both migration samples, a fresh documented installation, the full CI workflow, dependency audits, and the final security review.

## Verification

- Install from the documented steps on a fresh instance, configure a service, and verify a received page.
- Verify both migration samples and check that unsupported mappings are reported.
- Check the security review for unresolved high-severity issues. Record the human launch checkpoint in the status file.
