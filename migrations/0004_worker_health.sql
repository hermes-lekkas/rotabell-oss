-- SPDX-License-Identifier: AGPL-3.0-only

CREATE TABLE worker_heartbeat (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  last_completed_at timestamptz NOT NULL
);
