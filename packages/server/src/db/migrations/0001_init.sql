-- Archway Action Ledger — Single Clean Initial Schema
-- 4 Better Auth tables + 9 Action Ledger tables + fail-closed RLS + append-only receipts triggers.

-- 1. Better Auth Core Tables (standard schema)
CREATE TABLE IF NOT EXISTS "user" (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  "emailVerified" BOOLEAN NOT NULL DEFAULT FALSE,
  image TEXT,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS "session" (
  id TEXT PRIMARY KEY,
  "expiresAt" TIMESTAMPTZ NOT NULL,
  token TEXT NOT NULL UNIQUE,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "ipAddress" TEXT,
  "userAgent" TEXT,
  "userId" TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS "account" (
  id TEXT PRIMARY KEY,
  "accountId" TEXT NOT NULL,
  "providerId" TEXT NOT NULL,
  "userId" TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  "accessToken" TEXT,
  "refreshToken" TEXT,
  "idToken" TEXT,
  "accessTokenExpiresAt" TIMESTAMPTZ,
  "refreshTokenExpiresAt" TIMESTAMPTZ,
  scope TEXT,
  password TEXT,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS "verification" (
  id TEXT PRIMARY KEY,
  identifier TEXT NOT NULL,
  value TEXT NOT NULL,
  "expiresAt" TIMESTAMPTZ NOT NULL,
  "createdAt" TIMESTAMPTZ DEFAULT NOW(),
  "updatedAt" TIMESTAMPTZ DEFAULT NOW()
);

-- 2. Archway Action Ledger Tables
CREATE TABLE IF NOT EXISTS al_orgs (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  slack_channel_id TEXT,
  slack_team_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS al_members (
  org_id TEXT NOT NULL REFERENCES al_orgs(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'approver', 'viewer')),
  slack_user_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (org_id, user_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS ix_al_members_slack
  ON al_members (org_id, slack_user_id) WHERE slack_user_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS al_api_keys (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES al_orgs(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  key_prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  scopes TEXT[] NOT NULL DEFAULT ARRAY['actions:write', 'actions:read', 'receipts:read']::TEXT[],
  created_by TEXT NOT NULL,
  revoked_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ix_al_api_keys_org ON al_api_keys (org_id);

CREATE TABLE IF NOT EXISTS al_policies (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES al_orgs(id) ON DELETE CASCADE,
  version INTEGER NOT NULL CHECK (version >= 1),
  rules_json JSONB NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  updated_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (org_id, version)
);
CREATE UNIQUE INDEX IF NOT EXISTS ix_al_policies_one_active
  ON al_policies (org_id) WHERE active = TRUE;

CREATE TABLE IF NOT EXISTS al_kill_switches (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES al_orgs(id) ON DELETE CASCADE,
  scope TEXT NOT NULL CHECK (scope IN ('org', 'agent', 'action')),
  target TEXT,
  reason TEXT NOT NULL,
  engaged_by TEXT NOT NULL,
  engaged_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  released_by TEXT,
  released_at TIMESTAMPTZ,
  CHECK ((scope = 'org' AND target IS NULL) OR (scope IN ('agent', 'action') AND target IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS ix_al_kill_switches_active
  ON al_kill_switches (org_id) WHERE released_at IS NULL;

CREATE TABLE IF NOT EXISTS al_actions (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES al_orgs(id) ON DELETE CASCADE,
  idempotency_key TEXT,
  idempotency_digest TEXT,
  action TEXT NOT NULL,
  target TEXT NOT NULL,
  input_json JSONB NOT NULL,
  payload_sha256 TEXT NOT NULL,
  subject_ref TEXT,
  risk TEXT NOT NULL CHECK (risk IN ('low', 'standard', 'high', 'critical')),
  amount_cents BIGINT CHECK (amount_cents IS NULL OR amount_cents >= 0),
  currency TEXT,
  summary TEXT,
  agent_id TEXT NOT NULL,
  agent_name TEXT,
  run_id TEXT,
  status TEXT NOT NULL CHECK (status IN (
    'approved', 'pending_approval', 'denied', 'executing',
    'succeeded', 'failed', 'outcome_unknown', 'reconciled', 'expired'
  )),
  policy_reason TEXT NOT NULL,
  slack_channel TEXT,
  slack_ts TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (org_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS ix_al_actions_idem
  ON al_actions (org_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_al_actions_org_status
  ON al_actions (org_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS al_decisions (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES al_orgs(id) ON DELETE CASCADE,
  action_id TEXT NOT NULL,
  payload_sha256 TEXT NOT NULL,
  verdict TEXT NOT NULL CHECK (verdict IN ('approve', 'decline')),
  approver_user_id TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('cockpit', 'slack')),
  decline_reason TEXT,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (org_id, action_id),
  FOREIGN KEY (org_id, action_id) REFERENCES al_actions(org_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS al_warrants (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES al_orgs(id) ON DELETE CASCADE,
  action_id TEXT NOT NULL,
  payload_sha256 TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  outcome TEXT CHECK (outcome IS NULL OR outcome IN ('succeeded', 'failed', 'unknown')),
  provider_ref TEXT,
  error_code TEXT,
  summary TEXT,
  reconciliation_note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (org_id, action_id),
  FOREIGN KEY (org_id, action_id) REFERENCES al_actions(org_id, id) ON DELETE CASCADE
);
ALTER TABLE al_warrants ADD COLUMN IF NOT EXISTS reconciliation_note TEXT;
CREATE INDEX IF NOT EXISTS ix_al_warrants_open
  ON al_warrants (expires_at) WHERE consumed_at IS NULL;

CREATE TABLE IF NOT EXISTS al_receipts (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES al_orgs(id) ON DELETE CASCADE,
  seq BIGINT NOT NULL CHECK (seq >= 1),
  verb TEXT NOT NULL,
  action_id TEXT,
  actor_type TEXT NOT NULL CHECK (actor_type IN ('human', 'agent', 'system')),
  actor_id TEXT NOT NULL,
  payload_sha256 TEXT,
  subject_ref TEXT,
  body_digest TEXT NOT NULL,
  body_json JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  prev_hash TEXT NOT NULL,
  hash TEXT NOT NULL,
  UNIQUE (org_id, seq)
);
CREATE INDEX IF NOT EXISTS ix_al_receipts_org_seq ON al_receipts (org_id, seq DESC);
CREATE INDEX IF NOT EXISTS ix_al_receipts_action ON al_receipts (org_id, action_id) WHERE action_id IS NOT NULL;

-- 3. Single Append-Only Trigger on al_receipts (no update or delete ever permitted)
CREATE OR REPLACE FUNCTION al_receipts_immutable() RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'al_receipts is append-only (cannot %)', TG_OP;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_al_receipts_immutable ON al_receipts;
CREATE TRIGGER trg_al_receipts_immutable
  BEFORE UPDATE OR DELETE ON al_receipts
  FOR EACH ROW EXECUTE FUNCTION al_receipts_immutable();

DROP TRIGGER IF EXISTS trg_al_receipts_no_truncate ON al_receipts;
CREATE TRIGGER trg_al_receipts_no_truncate
  BEFORE TRUNCATE ON al_receipts
  FOR EACH STATEMENT EXECUTE FUNCTION al_receipts_immutable();

-- 4. Strictly Fail-Closed Tenant Row-Level Security (zero access when app.org_id is unset/empty)
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOR tbl IN
    SELECT unnest(ARRAY[
      'al_members', 'al_api_keys', 'al_policies', 'al_kill_switches',
      'al_actions', 'al_decisions', 'al_warrants', 'al_receipts'
    ])
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', tbl);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (org_id = nullif(current_setting(''app.org_id'', true), '''')) WITH CHECK (org_id = nullif(current_setting(''app.org_id'', true), ''''))',
      tbl
    );
  END LOOP;
END $$;

-- 5. Narrow Read-Only Auth & Membership Lookup Functions (allow pre-org auth under fail-closed RLS)
CREATE OR REPLACE FUNCTION al_lookup_api_key(p_key_hash TEXT)
RETURNS TABLE (id TEXT, org_id TEXT, agent_id TEXT, name TEXT, scopes TEXT[])
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT k.id, k.org_id, k.agent_id, k.name, k.scopes
  FROM al_api_keys k
  WHERE k.key_hash = p_key_hash
    AND k.revoked_at IS NULL
    AND (k.expires_at IS NULL OR k.expires_at > NOW())
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION al_list_user_orgs(p_user_id TEXT)
RETURNS TABLE (id TEXT, slug TEXT, name TEXT, role TEXT)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT o.id, o.slug, o.name, m.role
  FROM al_orgs o
  JOIN al_members m ON m.org_id = o.id
  WHERE m.user_id = p_user_id
  ORDER BY o.created_at ASC;
$$;

CREATE OR REPLACE FUNCTION al_lookup_member_role(p_org_id TEXT, p_user_id TEXT)
RETURNS TABLE (role TEXT)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT m.role
  FROM al_members m
  WHERE m.org_id = p_org_id AND m.user_id = p_user_id
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION al_lookup_slack_approver(p_org_id TEXT, p_slack_user_id TEXT)
RETURNS TABLE (id TEXT, email TEXT, name TEXT, role TEXT, slack_team_id TEXT)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT u.id, u.email, u.name, m.role, o.slack_team_id
  FROM al_members m
  JOIN "user" u ON u.id = m.user_id
  JOIN al_orgs o ON o.id = m.org_id
  WHERE m.org_id = p_org_id
    AND m.slack_user_id = p_slack_user_id
    AND m.role IN ('owner', 'admin', 'approver')
  LIMIT 1;
$$;
