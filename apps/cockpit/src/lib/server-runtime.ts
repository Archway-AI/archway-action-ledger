import {
  createActionLedgerAuth,
  createActionLedgerService,
  createApp,
  createPool,
  createSlackNotifier,
  readConsoleOidcConfigFromEnv,
} from "@archwayai/action-ledger-server";

type FetchApp = { fetch: (req: Request) => Response | Promise<Response> };
type RuntimeState = { appPromise: Promise<FetchApp> | null };
type EnvMap = Readonly<Record<string, string | undefined>>;
export type UpstreamServerUrlResolution =
  | { readonly configured: false }
  | { readonly configured: true; readonly ok: true; readonly origin: string }
  | { readonly configured: true; readonly ok: false };

const RUNTIME_SYMBOL = Symbol.for("archway.actionLedger.embeddedRuntime");
const HOP =
  "connection keep-alive proxy-authenticate proxy-authorization te trailers transfer-encoding upgrade".split(
    " ",
  );
const REQ_DROP = new Set([...HOP, "host", "content-length"]);
const RES_DROP = new Set([...HOP, "content-encoding", "content-length", "set-cookie"]);

const envVal = (env: EnvMap, k: string) => env[k]?.trim() || undefined;
const toOrigin = (raw: string | undefined) => {
  const t = raw?.trim();
  return t ? new URL(/^https?:\/\//i.test(t) ? t : `https://${t}`).origin : null;
};

export function resolveUpstreamServerUrl(env: EnvMap = process.env): UpstreamServerUrlResolution {
  const raw = envVal(env, "ACTION_LEDGER_SERVER_URL");
  if (!raw) return { configured: false };
  try {
    const u = new URL(raw);
    const ok =
      (u.protocol === "http:" || u.protocol === "https:") &&
      !u.username &&
      !u.password &&
      !u.search &&
      !u.hash &&
      u.pathname === "/";
    if (ok) return { configured: true, ok: true, origin: u.origin };
  } catch {}
  return { configured: true, ok: false };
}

export function resolveRuntimeOrigins(env: EnvMap = process.env) {
  const preview = envVal(env, "VERCEL_ENV")?.toLowerCase() === "preview";
  const branch = toOrigin(env["VERCEL_BRANCH_URL"]);
  const deploy = toOrigin(env["VERCEL_URL"]);
  const prod = toOrigin(env["VERCEL_PROJECT_PRODUCTION_URL"]);
  const fallback = preview
    ? (branch ?? deploy ?? "http://localhost:4111")
    : (prod ?? deploy ?? "http://localhost:4111");
  const origin = toOrigin(env["ACTION_LEDGER_ORIGIN"]) ?? fallback;
  const cockpitOrigin = toOrigin(env["COCKPIT_ORIGIN"]) ?? origin;
  const trusted = new Set([origin, cockpitOrigin]);
  if (preview && branch) trusted.add(branch);
  if (preview && deploy) trusted.add(deploy);
  return { origin, cockpitOrigin, trustedOrigins: Array.from(trusted) };
}

async function buildApp(dbUrl: string, secret: string, warrantSecret: string): Promise<FetchApp> {
  const pool = createPool(dbUrl, 5);
  try {
    const env = process.env;
    const { origin, cockpitOrigin, trustedOrigins } = resolveRuntimeOrigins(env);
    const gId = envVal(env, "GOOGLE_CLIENT_ID");
    const gSec = envVal(env, "GOOGLE_CLIENT_SECRET");
    const consoleOidc = readConsoleOidcConfigFromEnv(env);
    const auth = createActionLedgerAuth({
      pool,
      origin,
      secret,
      trustedOrigins,
      ...(gId && gSec ? { google: { clientId: gId, clientSecret: gSec } } : {}),
      ...(consoleOidc ? { consoleOidc } : {}),
    });
    const slackTok = envVal(env, "SLACK_BOT_TOKEN");
    const slackSig = envVal(env, "SLACK_SIGNING_SECRET");
    const subjectPepper = envVal(env, "ACTION_LEDGER_SUBJECT_PEPPER");
    const service = createActionLedgerService({
      pool,
      auth,
      warrantSecret,
      cockpitOrigin,
      ...(subjectPepper ? { subjectPepper } : {}),
      ...(slackTok ? { slack: createSlackNotifier(slackTok) } : {}),
    });
    return createApp({
      auth,
      service,
      origin,
      cockpitOrigin,
      trustedOrigins,
      disableSse: env["VERCEL"] === "1",
      ...(slackSig ? { slackSigningSecret: slackSig } : {}),
    });
  } catch (err) {
    await pool.end().catch(() => {});
    throw err;
  }
}

function errRes(status: number, code: string, message: string, retryable: boolean) {
  const next = "Verify ACTION_LEDGER_SERVER_URL or embedded DATABASE_URL and secrets.";
  return new Response(JSON.stringify({ code, message, retryable, next_action: next }), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

function copyHeaders(src: Headers, drop: Set<string>): Headers {
  const out = new Headers();
  src.forEach((v, k) => {
    if (!drop.has(k.toLowerCase())) out.append(k, v);
  });
  return out;
}

async function proxyRequest(req: Request, origin: string): Promise<Response> {
  const incoming = new URL(req.url);
  if (!incoming.pathname.startsWith("/") || incoming.pathname.startsWith("//")) {
    return errRes(400, "invalid_proxy_path", "Invalid proxy path.", false);
  }
  const target = new URL(`${incoming.pathname}${incoming.search}`, origin);
  if (target.origin !== origin) {
    return errRes(503, "upstream_server_invalid", "Upstream origin mismatch.", false);
  }
  const method = req.method.toUpperCase();
  const stream = method !== "GET" && method !== "HEAD" && req.body;
  const init: RequestInit & { duplex?: "half" } = {
    method,
    headers: copyHeaders(req.headers, REQ_DROP),
    redirect: "manual",
    signal: req.signal,
    ...(stream ? { body: req.body, duplex: "half" } : {}),
  };
  let up: Response;
  try {
    up = await fetch(target.toString(), init);
  } catch {
    return errRes(503, "upstream_server_unreachable", "Action Ledger server unreachable.", true);
  }
  const resHeaders = copyHeaders(up.headers, RES_DROP);
  for (const c of up.headers.getSetCookie?.() ?? []) resHeaders.append("set-cookie", c);
  return new Response(up.body, { status: up.status, headers: resHeaders });
}

export async function handleActionLedgerRequest(req: Request): Promise<Response> {
  const upstream = resolveUpstreamServerUrl(process.env);
  if (upstream.configured) {
    return upstream.ok
      ? proxyRequest(req, upstream.origin)
      : errRes(503, "upstream_server_invalid", "Invalid ACTION_LEDGER_SERVER_URL origin.", false);
  }
  const db = envVal(process.env, "DATABASE_URL");
  const auth = envVal(process.env, "ACTION_LEDGER_AUTH_SECRET");
  const warrant = envVal(process.env, "ACTION_LEDGER_WARRANT_SECRET");
  if (!db || !auth || !warrant) {
    return errRes(503, "embedded_server_not_configured", "Embedded server unconfigured.", false);
  }
  const g = globalThis as Record<symbol, RuntimeState | undefined>;
  const state = (g[RUNTIME_SYMBOL] ??= { appPromise: null });
  state.appPromise ??= buildApp(db, auth, warrant).catch((err) => {
    state.appPromise = null;
    throw err;
  });
  try {
    return (await state.appPromise).fetch(req);
  } catch (err) {
    console.error("[action-ledger] init failed:", err instanceof Error ? err.message : String(err));
    return errRes(
      503,
      "embedded_server_init_failed",
      "Embedded server failed to initialize.",
      true,
    );
  }
}
