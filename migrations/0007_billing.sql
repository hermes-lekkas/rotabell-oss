-- SPDX-License-Identifier: AGPL-3.0-only

CREATE TABLE billing_receipts (
  organization_id uuid NOT NULL REFERENCES organizations (id),
  event_id text NOT NULL,
  received_at timestamptz NOT NULL,
  PRIMARY KEY (organization_id, event_id)
);

CREATE TABLE billing_checkouts (
  organization_id uuid PRIMARY KEY REFERENCES organizations (id),
  checkout_id text NOT NULL
);
