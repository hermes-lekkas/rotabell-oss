-- SPDX-License-Identifier: AGPL-3.0-only

CREATE TABLE organizations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL
);

CREATE TABLE teams (
  organization_id uuid NOT NULL REFERENCES organizations (id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  name text NOT NULL,
  PRIMARY KEY (organization_id, id)
);

CREATE TABLE users (
  organization_id uuid NOT NULL REFERENCES organizations (id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  email text NOT NULL,
  display_name text NOT NULL,
  PRIMARY KEY (organization_id, id),
  UNIQUE (organization_id, email)
);

CREATE TABLE team_members (
  organization_id uuid NOT NULL,
  team_id uuid NOT NULL,
  user_id uuid NOT NULL,
  PRIMARY KEY (organization_id, team_id, user_id),
  FOREIGN KEY (organization_id, team_id) REFERENCES teams (organization_id, id),
  FOREIGN KEY (organization_id, user_id) REFERENCES users (organization_id, id)
);

CREATE TABLE contact_methods (
  organization_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  channel text NOT NULL,
  destination text NOT NULL,
  priority integer NOT NULL DEFAULT 0 CHECK (priority >= 0),
  enabled boolean NOT NULL DEFAULT true,
  PRIMARY KEY (organization_id, id),
  UNIQUE (organization_id, user_id, channel, destination),
  FOREIGN KEY (organization_id, user_id) REFERENCES users (organization_id, id)
);

CREATE TABLE schedules (
  organization_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  team_id uuid NOT NULL,
  name text NOT NULL,
  timezone text NOT NULL,
  PRIMARY KEY (organization_id, id),
  FOREIGN KEY (organization_id, team_id) REFERENCES teams (organization_id, id)
);

CREATE TABLE schedule_layers (
  organization_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  schedule_id uuid NOT NULL,
  starts_on date NOT NULL,
  handoff_local_time time NOT NULL,
  shift_days integer NOT NULL CHECK (shift_days > 0),
  PRIMARY KEY (organization_id, id),
  FOREIGN KEY (organization_id, schedule_id) REFERENCES schedules (organization_id, id)
);

CREATE TABLE schedule_rotation_members (
  organization_id uuid NOT NULL,
  layer_id uuid NOT NULL,
  position integer NOT NULL CHECK (position >= 0),
  user_id uuid NOT NULL,
  PRIMARY KEY (organization_id, layer_id, position),
  FOREIGN KEY (organization_id, layer_id) REFERENCES schedule_layers (organization_id, id),
  FOREIGN KEY (organization_id, user_id) REFERENCES users (organization_id, id)
);

CREATE TABLE schedule_overrides (
  organization_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  schedule_id uuid NOT NULL,
  user_id uuid NOT NULL,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL CHECK (ends_at > starts_at),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, id),
  FOREIGN KEY (organization_id, schedule_id) REFERENCES schedules (organization_id, id),
  FOREIGN KEY (organization_id, user_id) REFERENCES users (organization_id, id)
);

CREATE TABLE escalation_policies (
  organization_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  team_id uuid NOT NULL,
  name text NOT NULL,
  repeat_count integer NOT NULL DEFAULT 0 CHECK (repeat_count >= 0),
  acknowledgement_timeout_seconds integer CHECK (acknowledgement_timeout_seconds > 0),
  PRIMARY KEY (organization_id, id),
  FOREIGN KEY (organization_id, team_id) REFERENCES teams (organization_id, id)
);

CREATE TABLE policy_steps (
  organization_id uuid NOT NULL,
  policy_id uuid NOT NULL,
  position integer NOT NULL CHECK (position >= -1),
  delay_seconds integer NOT NULL CHECK (delay_seconds >= 0),
  PRIMARY KEY (organization_id, policy_id, position),
  FOREIGN KEY (organization_id, policy_id) REFERENCES escalation_policies (organization_id, id)
);

CREATE TABLE policy_targets (
  organization_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  policy_id uuid NOT NULL,
  step_position integer NOT NULL,
  user_id uuid,
  schedule_id uuid,
  PRIMARY KEY (organization_id, id),
  CHECK (num_nonnulls(user_id, schedule_id) = 1),
  FOREIGN KEY (organization_id, policy_id, step_position) REFERENCES policy_steps (organization_id, policy_id, position),
  FOREIGN KEY (organization_id, user_id) REFERENCES users (organization_id, id),
  FOREIGN KEY (organization_id, schedule_id) REFERENCES schedules (organization_id, id)
);

CREATE TABLE services (
  organization_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  team_id uuid NOT NULL,
  policy_id uuid NOT NULL,
  name text NOT NULL,
  PRIMARY KEY (organization_id, id),
  FOREIGN KEY (organization_id, team_id) REFERENCES teams (organization_id, id),
  FOREIGN KEY (organization_id, policy_id) REFERENCES escalation_policies (organization_id, id)
);

CREATE TABLE integration_keys (
  organization_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  service_id uuid NOT NULL,
  name text NOT NULL,
  key_hash text NOT NULL UNIQUE,
  revoked_at timestamptz,
  PRIMARY KEY (organization_id, id),
  FOREIGN KEY (organization_id, service_id) REFERENCES services (organization_id, id)
);

CREATE TABLE incidents (
  organization_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  service_id uuid NOT NULL,
  policy_id uuid NOT NULL,
  policy_plan jsonb NOT NULL,
  dedup_key text NOT NULL,
  title text NOT NULL,
  state text NOT NULL CHECK (state IN ('triggered', 'acknowledged', 'resolved')),
  generation integer NOT NULL DEFAULT 0 CHECK (generation >= 0),
  created_at timestamptz NOT NULL,
  acknowledged_at timestamptz,
  resolved_at timestamptz,
  PRIMARY KEY (organization_id, id),
  FOREIGN KEY (organization_id, service_id) REFERENCES services (organization_id, id),
  FOREIGN KEY (organization_id, policy_id) REFERENCES escalation_policies (organization_id, id)
);

CREATE UNIQUE INDEX incidents_open_key ON incidents (organization_id, service_id, dedup_key) WHERE state <> 'resolved';

CREATE TABLE alerts (
  organization_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  service_id uuid NOT NULL,
  incident_id uuid,
  event_id text NOT NULL,
  dedup_key text NOT NULL,
  title text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('triggered', 'resolved')),
  occurred_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL,
  PRIMARY KEY (organization_id, id),
  UNIQUE (organization_id, service_id, event_id),
  FOREIGN KEY (organization_id, service_id) REFERENCES services (organization_id, id),
  FOREIGN KEY (organization_id, incident_id) REFERENCES incidents (organization_id, id)
);

CREATE INDEX alerts_stream ON alerts (organization_id, service_id, dedup_key, occurred_at DESC, (kind = 'resolved') DESC);

CREATE TABLE incident_events (
  organization_id uuid NOT NULL,
  id bigint GENERATED ALWAYS AS IDENTITY,
  incident_id uuid NOT NULL,
  kind text NOT NULL,
  details jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL,
  PRIMARY KEY (organization_id, id),
  FOREIGN KEY (organization_id, incident_id) REFERENCES incidents (organization_id, id)
);

CREATE INDEX incident_events_timeline ON incident_events (organization_id, incident_id, id);

CREATE TABLE notifications (
  organization_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  incident_id uuid NOT NULL,
  user_id uuid NOT NULL,
  generation integer NOT NULL,
  cycle integer NOT NULL,
  step_position integer NOT NULL,
  status text NOT NULL CHECK (status IN ('pending', 'sent', 'failed', 'cancelled')),
  contact_ids uuid[] NOT NULL,
  contact_index integer NOT NULL DEFAULT 0,
  attempt_count integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (organization_id, id),
  UNIQUE (organization_id, incident_id, generation, cycle, step_position, user_id),
  FOREIGN KEY (organization_id, incident_id) REFERENCES incidents (organization_id, id),
  FOREIGN KEY (organization_id, user_id) REFERENCES users (organization_id, id)
);

CREATE TABLE delivery_attempts (
  organization_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  notification_id uuid NOT NULL,
  contact_method_id uuid NOT NULL,
  attempt_number integer NOT NULL CHECK (attempt_number > 0),
  channel text NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('sent', 'retryable', 'permanent', 'uncertain')),
  error_code text,
  attempted_at timestamptz NOT NULL,
  PRIMARY KEY (organization_id, id),
  UNIQUE (organization_id, notification_id, contact_method_id, attempt_number),
  FOREIGN KEY (organization_id, notification_id) REFERENCES notifications (organization_id, id),
  FOREIGN KEY (organization_id, contact_method_id) REFERENCES contact_methods (organization_id, id)
);

CREATE TABLE pending_actions (
  organization_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  incident_id uuid NOT NULL,
  notification_id uuid,
  kind text NOT NULL CHECK (kind IN ('escalate', 'ack_expire', 'deliver')),
  next_run_at timestamptz NOT NULL,
  generation integer NOT NULL,
  cycle integer NOT NULL DEFAULT 0,
  step_position integer NOT NULL DEFAULT 0,
  PRIMARY KEY (organization_id, id),
  CHECK ((kind = 'deliver') = (notification_id IS NOT NULL)),
  FOREIGN KEY (organization_id, incident_id) REFERENCES incidents (organization_id, id),
  FOREIGN KEY (organization_id, notification_id) REFERENCES notifications (organization_id, id)
);

CREATE INDEX pending_actions_due ON pending_actions (next_run_at, id);
CREATE UNIQUE INDEX pending_actions_delivery ON pending_actions (organization_id, notification_id) WHERE notification_id IS NOT NULL;
CREATE UNIQUE INDEX pending_actions_incident ON pending_actions (organization_id, incident_id, generation, kind, cycle, step_position) WHERE notification_id IS NULL;
