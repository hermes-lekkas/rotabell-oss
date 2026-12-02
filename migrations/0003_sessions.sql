-- SPDX-License-Identifier: AGPL-3.0-only

ALTER TABLE users ADD COLUMN password_hash text,
  ADD COLUMN role text NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member'));
CREATE INDEX users_login ON users (email) WHERE password_hash IS NOT NULL;

CREATE TABLE sessions (
  organization_id uuid NOT NULL,
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL,
  csrf text NOT NULL,
  expires_at timestamptz NOT NULL,
  FOREIGN KEY (organization_id, user_id) REFERENCES users (organization_id, id)
);
CREATE INDEX sessions_expiry ON sessions (expires_at);

CREATE TABLE sign_in_windows (
  key_hash text PRIMARY KEY,
  window_start timestamptz NOT NULL,
  request_count integer NOT NULL CHECK (request_count > 0)
);
