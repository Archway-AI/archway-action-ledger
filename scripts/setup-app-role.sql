-- Archway Action Ledger — Least-Privilege Runtime Postgres Role Setup
--
-- Run ONCE as your BYPASSRLS migration owner role (e.g. `neondb_owner` on Neon or `postgres`)
-- AFTER running `ACTION_LEDGER_MIGRATE_ONLY=1 ...`. Safe and idempotent to re-run (including
-- under non-superuser managed-Postgres owners such as Neon's `neondb_owner`).
--
-- Usage (pass password via env var so it never appears on CLI argv/ps):
--   APP_DB_PASSWORD="$(openssl rand -hex 24)" \
--   psql "$MIGRATION_DATABASE_URL" -v app_role=al_app -f scripts/setup-app-role.sql
--
-- Security properties:
-- - `NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE` — Postgres enforces fail-closed `FORCE ROW LEVEL SECURITY`.
-- - Refuses to proceed if an existing target role holds elevated privileges (`SUPERUSER`, `BYPASSRLS`, `CREATEDB`, `CREATEROLE`).
-- - Uses nested `format('DO %L;', ...)` (zero dollar-quoting) so arbitrary passwords cannot break out of SQL quoting.
-- - Converges privileges on every run by revoking `PUBLIC` and prior grants on all 13 Action Ledger + Better Auth tables first.
-- - Zero `DELETE` grants on any `al_*` table; `al_orgs`, `al_members`, `al_decisions`, and `al_receipts` are strictly `SELECT, INSERT`.
-- - `EXECUTE` on the 4 pre-org `SECURITY DEFINER` lookup functions is revoked from `PUBLIC` and granted only to the runtime role.

\set ON_ERROR_STOP on

\if :{?app_role}
\else
\set app_role al_app
\endif

\if :{?app_password}
\else
\getenv app_password APP_DB_PASSWORD
\endif

\if :{?app_password}
\else
DO $$
BEGIN
  RAISE EXCEPTION 'Set APP_DB_PASSWORD env var (or pass -v app_password=...) before running setup-app-role.sql.';
END $$;
\endif

SELECT format(
  'DO %L;',
  format(
    'DECLARE
       r RECORD;
       v_role TEXT := %L;
       v_pass TEXT := %L;
     BEGIN
       IF v_role IS NULL OR length(trim(v_role)) = 0 THEN
         RAISE EXCEPTION ''app_role must be non-empty'';
       END IF;
       IF v_pass IS NULL OR length(trim(v_pass)) < 16 OR v_pass = ''REPLACE_WITH_STRONG_PASSWORD'' THEN
         RAISE EXCEPTION ''app_password must be a strong non-placeholder password (>= 16 chars)'';
       END IF;
       SELECT rolsuper, rolbypassrls, rolcreatedb, rolcreaterole
         INTO r
         FROM pg_roles
        WHERE rolname = v_role;
       IF NOT FOUND THEN
         EXECUTE format(''CREATE ROLE %%I LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD %%L'', v_role, v_pass);
       ELSE
         IF r.rolsuper OR r.rolbypassrls OR r.rolcreatedb OR r.rolcreaterole THEN
           RAISE EXCEPTION ''Existing role %% has forbidden elevated privileges (super=%%, bypassrls=%%, createdb=%%, createrole=%%); strip or drop it manually first'',
             v_role, r.rolsuper, r.rolbypassrls, r.rolcreatedb, r.rolcreaterole;
         END IF;
         EXECUTE format(''ALTER ROLE %%I WITH LOGIN PASSWORD %%L'', v_role, v_pass);
       END IF;
     END;',
    :'app_role',
    :'app_password'
  )
) \gexec

SELECT format(
  'GRANT CONNECT ON DATABASE %I TO %I;',
  current_database(), :'app_role'
) \gexec

GRANT USAGE ON SCHEMA public TO :"app_role";

-- Converge table permissions cleanly on re-runs and lock down PUBLIC on all Action Ledger + Better Auth tables
REVOKE ALL ON TABLE
  "user", "session", "account", "verification",
  al_orgs, al_members, al_api_keys, al_policies, al_kill_switches,
  al_actions, al_decisions, al_feedback, al_warrants, al_receipts
FROM PUBLIC;

REVOKE ALL ON TABLE
  "user", "session", "account", "verification",
  al_orgs, al_members, al_api_keys, al_policies, al_kill_switches,
  al_actions, al_decisions, al_feedback, al_warrants, al_receipts
FROM :"app_role";

-- Better Auth tables require full CRUD for session/account/verification lifecycle
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "user", "session", "account", "verification" TO :"app_role";

-- Append-only / immutable Action Ledger tables (NO UPDATE, NO DELETE, NO TRUNCATE)
GRANT SELECT, INSERT ON TABLE al_orgs, al_members, al_decisions, al_feedback, al_receipts TO :"app_role";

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
