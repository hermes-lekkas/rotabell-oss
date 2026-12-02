-- SPDX-License-Identifier: AGPL-3.0-only

ALTER TABLE contact_methods ADD COLUMN verified_at timestamptz;

CREATE TABLE phone_verifications (
  organization_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  phone_e164 text NOT NULL,
  code_hash text NOT NULL,
  expires_at timestamptz NOT NULL,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, id),
  FOREIGN KEY (organization_id, user_id) REFERENCES users (organization_id, id)
);

CREATE INDEX phone_verifications_user_idx ON phone_verifications (organization_id, user_id, created_at DESC);

CREATE TABLE phone_credit_grants (
  organization_id uuid NOT NULL REFERENCES organizations (id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  source text NOT NULL CHECK (source IN ('monthly_pro', 'topup', 'adjustment')),
  reference_id text NOT NULL,
  credits integer NOT NULL CHECK (credits > 0),
  period_month text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, id),
  UNIQUE (organization_id, source, reference_id)
);

CREATE TABLE phone_usage_ledger (
  organization_id uuid NOT NULL REFERENCES organizations (id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  notification_id uuid,
  incident_id uuid,
  user_id uuid,
  channel text NOT NULL CHECK (channel IN ('sms', 'voice')),
  country_code text NOT NULL,
  credits_used integer NOT NULL CHECK (credits_used > 0),
  estimated_cost_micro_eur integer NOT NULL CHECK (estimated_cost_micro_eur >= 0),
  provider_sid text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, id),
  FOREIGN KEY (organization_id, user_id) REFERENCES users (organization_id, id)
);

CREATE INDEX phone_usage_org_created_idx ON phone_usage_ledger (organization_id, created_at DESC);

CREATE TABLE phone_warning_receipts (
  organization_id uuid NOT NULL REFERENCES organizations (id),
  period_month text NOT NULL,
  threshold integer NOT NULL CHECK (threshold IN (50, 80, 100)),
  sent_at timestamptz NOT NULL,
  PRIMARY KEY (organization_id, period_month, threshold)
);

CREATE TABLE phone_action_tokens (
  token_hash text PRIMARY KEY,
  organization_id uuid NOT NULL,
  incident_id uuid NOT NULL,
  user_id uuid NOT NULL,
  generation integer NOT NULL CHECK (generation >= 0),
  channel text NOT NULL CHECK (channel IN ('sms', 'voice')),
  phone_e164 text NOT NULL,
  short_code text NOT NULL,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  FOREIGN KEY (organization_id, incident_id) REFERENCES incidents (organization_id, id),
  FOREIGN KEY (organization_id, user_id) REFERENCES users (organization_id, id)
);

CREATE INDEX phone_action_tokens_phone_idx ON phone_action_tokens (phone_e164, expires_at DESC);
