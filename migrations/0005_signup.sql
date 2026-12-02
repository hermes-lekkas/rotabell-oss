-- SPDX-License-Identifier: AGPL-3.0-only

CREATE TABLE signup_tokens (
  token_hash text PRIMARY KEY,
  email text NOT NULL,
  address_hash text NOT NULL,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz
);
CREATE INDEX signup_tokens_created ON signup_tokens (created_at);
