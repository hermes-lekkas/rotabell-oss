-- SPDX-License-Identifier: AGPL-3.0-only

ALTER TABLE integration_keys ADD COLUMN provider text NOT NULL DEFAULT 'generic'
  CHECK (provider IN ('generic', 'alertmanager', 'grafana', 'uptime-kuma'));

CREATE TABLE integration_windows (
  organization_id uuid NOT NULL,
  integration_key_id uuid NOT NULL,
  window_start timestamptz NOT NULL,
  request_count integer NOT NULL CHECK (request_count > 0),
  PRIMARY KEY (organization_id, integration_key_id),
  FOREIGN KEY (organization_id, integration_key_id) REFERENCES integration_keys (organization_id, id)
);
