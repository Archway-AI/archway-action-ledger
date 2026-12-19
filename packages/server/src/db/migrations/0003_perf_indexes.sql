-- Archway Action Ledger v0.2.1 — Partial & Covering Indexes for Hot Runtime Paths
-- Strictly additive & idempotent; eliminates full org scans on sweep, daily spend caps,
-- action feeds, feedback declines, and per-action receipt lookups.

CREATE INDEX IF NOT EXISTS ix_al_actions_pending_expiry
  ON al_actions (org_id, expires_at)
  WHERE status = 'pending_approval';

CREATE INDEX IF NOT EXISTS ix_al_warrants_org_open
  ON al_warrants (org_id, expires_at)
  WHERE consumed_at IS NULL;

CREATE INDEX IF NOT EXISTS ix_al_actions_daily_auto_spend
  ON al_actions (org_id, created_at DESC) INCLUDE (amount_cents)
  WHERE policy_reason = 'policy_auto_allowed' AND amount_cents IS NOT NULL;

CREATE INDEX IF NOT EXISTS ix_al_actions_org_created
  ON al_actions (org_id, created_at DESC);

CREATE INDEX IF NOT EXISTS ix_al_decisions_org_created
  ON al_decisions (org_id, created_at DESC);

CREATE INDEX IF NOT EXISTS ix_al_decisions_org_declines
  ON al_decisions (org_id, created_at DESC)
  WHERE verdict = 'decline' AND (decline_reason IS NOT NULL OR note IS NOT NULL);

CREATE INDEX IF NOT EXISTS ix_al_receipts_org_action_seq
  ON al_receipts (org_id, action_id, seq DESC)
  WHERE action_id IS NOT NULL;
