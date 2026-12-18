-- Archway Action Ledger v0.2 — Hook Capture, Trace Pointers, Outcomes & Human Reinforcement Feedback
-- Strictly additive & idempotent; enforces fail-closed FORCE ROW LEVEL SECURITY on al_feedback.

ALTER TABLE al_actions
  ADD COLUMN IF NOT EXISTS attestation TEXT NOT NULL DEFAULT 'warrant_governed'
    CHECK (attestation IN ('warrant_governed', 'policy_auto', 'agent_reported'));

ALTER TABLE al_actions
  ADD COLUMN IF NOT EXISTS rationale TEXT;

ALTER TABLE al_actions
  ADD COLUMN IF NOT EXISTS trace_json JSONB;

ALTER TABLE al_actions
  ADD COLUMN IF NOT EXISTS outcome_json JSONB;

ALTER TABLE al_actions
  ADD COLUMN IF NOT EXISTS policy_violation BOOLEAN NOT NULL DEFAULT FALSE;

-- Expand status check to include 'recorded' (1-call observed/pre-approved actions without a warrant)
ALTER TABLE al_actions DROP CONSTRAINT IF EXISTS al_actions_status_check;
ALTER TABLE al_actions ADD CONSTRAINT al_actions_status_check CHECK (status IN (
  'approved', 'pending_approval', 'denied', 'executing',
  'succeeded', 'failed', 'outcome_unknown', 'reconciled', 'expired', 'recorded'
));

CREATE INDEX IF NOT EXISTS ix_al_actions_org_violation
  ON al_actions (org_id, created_at DESC) WHERE policy_violation = TRUE;

CREATE INDEX IF NOT EXISTS ix_al_actions_org_attestation
  ON al_actions (org_id, attestation, created_at DESC);

-- Append-only human reinforcement & direction feedback attached to any action (gated or observed)
CREATE TABLE IF NOT EXISTS al_feedback (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES al_orgs(id) ON DELETE CASCADE,
  action_id TEXT NOT NULL,
  author_user_id TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('cockpit', 'slack')),
  signal TEXT NOT NULL CHECK (signal IN ('reinforce', 'direct', 'correct')),
  reason_code TEXT CHECK (reason_code IS NULL OR reason_code IN (
    'missing_business_rule', 'wrong_judgment', 'wrong_tone_or_creative',
    'bad_or_stale_data', 'timing_only',
    'great_judgment', 'outcome_confirmed', 'policy_violation'
  )),
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  FOREIGN KEY (org_id, action_id) REFERENCES al_actions(org_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS ix_al_feedback_org_created
  ON al_feedback (org_id, created_at DESC);

CREATE INDEX IF NOT EXISTS ix_al_feedback_org_action
  ON al_feedback (org_id, action_id, created_at DESC);

-- Fail-closed tenant isolation on al_feedback
ALTER TABLE al_feedback ENABLE ROW LEVEL SECURITY;
ALTER TABLE al_feedback FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON al_feedback;
CREATE POLICY tenant_isolation ON al_feedback
  USING (org_id = nullif(current_setting('app.org_id', true), ''))
  WITH CHECK (org_id = nullif(current_setting('app.org_id', true), ''));
