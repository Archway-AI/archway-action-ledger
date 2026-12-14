-- Archway Action Ledger — Least-Privilege Runtime Postgres Role Setup
--
-- Run ONCE as your BYPASSRLS migration owner role (e.g. `neondb_owner` on Neon or `postgres`)
-- AFTER running `ACTION_LEDGER_MIGRATE_ONLY=1 npx @archwayai/action-ledger-server`.
--
-- Usage (replace the placeholder password before executing):
--   psql "$MIGRATION_DATABASE_URL" -v app_role=al_app -v app_password="REPLACE_WITH_STRONG_PASSWORD" -f scripts/setup-app-role.sql
--
-- Security properties:
-- - `NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE` — Postgres enforces fail-closed `FORCE ROW LEVEL SECURITY`.
-- - Zero `DELETE` grants on any `al_*` table; `al_orgs`, `al_members`, `al_decisions`, and `al_receipts` are strictly `SELECT, INSERT`.
-- - `al_receipts` cannot be `UPDATE`d, `DELETE`d, or `TRUNCATE`d by RBAC *or* triggers.
-- - `EXECUTE` on the 4 pre-org `SECURITY DEFINER` lookup functions is revoked from `PUBLIC` and granted only to the runtime role.

\if :{?app_role}
\else
\set app_role al_app
\endif

SELECT format(
  'DO $do$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = %L) THEN CREATE ROLE %I LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD %L; ELSE ALTER ROLE %I WITH LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD %L; END IF; END $do$;',
  :'app_role', :'app_role', :'app_password', :'app_role', :'app_password'
) \gexec

SELECT format(
  'GRANT CONNECT ON DATABASE %I TO %I;',
  current_database(), :'app_role'
) \gexec

GRANT USAGE ON SCHEMA public TO :"app_role";

-- Better Auth tables require full CRUD for session/account/verification lifecycle
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "user", "session", "account", "verification" TO :"app_role";

-- Append-only / immutable Action Ledger tables (NO UPDATE, NO DELETE, NO TRUNCATE)
GRANT SELECT, INSERT ON TABLE al_orgs, al_members, al_decisions, al_receipts TO :"app_role";

-- Stateful Action Ledger tables (NO DELETE)
GRANT SELECT, INSERT, UPDATE ON TABLE al_api_keys, al_policies, al_kill_switches, al_actions, al_warrants TO :"app_role";

-- Lock down the 4 pre-org SECURITY DEFINER lookup functions
REVOKE ALL ON FUNCTION al_lookup_api_key(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION al_list_user_orgs(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION al_lookup_member_role(TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION al_lookup_slack_approver(TEXT, TEXT) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION al_lookup_api_key(TEXT) TO :"app_role";
GRANT EXECUTE ON FUNCTION al_list_user_orgs(TEXT) TO :"app_role";
GRANT EXECUTE ON FUNCTION al_lookup_member_role(TEXT, TEXT) TO :"app_role";
GRANT EXECUTE ON FUNCTION al_lookup_slack_approver(TEXT, TEXT) TO :"app_role";
