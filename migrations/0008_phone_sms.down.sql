-- SPDX-License-Identifier: AGPL-3.0-only

DROP TABLE phone_action_tokens;
DROP TABLE phone_warning_receipts;
DROP TABLE phone_usage_ledger;
DROP TABLE phone_credit_grants;
DROP TABLE phone_verifications;
ALTER TABLE contact_methods DROP COLUMN verified_at;
