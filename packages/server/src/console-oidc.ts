import { createPublicKey, verify, type KeyObject } from "node:crypto";

export interface ConsoleOidcJwk {
  readonly kty?: string;
  readonly kid?: string;
  readonly use?: string;
  readonly alg?: string;
  readonly key_ops?: readonly string[];
  readonly n?: string;
  readonly e?: string;
  readonly crv?: string;
  readonly x?: string;
  readonly y?: string;
  readonly [prop: string]: unknown;
}

export interface ConsoleOidcJwks {
  readonly keys: readonly ConsoleOidcJwk[];
}

export interface ConsoleOidcConfig {
  /** Canonical HTTPS issuer URL (loopback HTTP allowed only when `allowLoopbackHttp` is true). */
  readonly issuer: string;
  /** Exact expected `aud` URI for this Action Ledger instance. */
  readonly audience: string;
  /** Optional JWKS endpoint URL (defaults to `<issuer>/.well-known/jwks.json`). */
  readonly jwksUrl?: string;
  /** Optional static JWKS document (deterministic tests; skips remote HTTP fetch). */
  readonly jwks?: ConsoleOidcJwks;
  /** Optional strict Console org -> Action Ledger org mapping. Unmapped orgs fail closed. */
  readonly orgMap?: ReadonlyMap<string, string> | Readonly<Record<string, string>>;
  /** Allow loopback `http://` (`127.0.0.1`, `localhost`, `[::1]`) outside production. Default `false`. */
  readonly allowLoopbackHttp?: boolean;
  /** Clock skew tolerance in seconds (`0..60`, default `30`). */
  readonly clockSkewSeconds?: number;
  /** Bounded JWKS fetch timeout in milliseconds (default `5000`). */
  readonly jwksTimeoutMs?: number;
  /** JWKS cache TTL in milliseconds (default `300_000`). */
  readonly jwksCacheTtlMs?: number;
  /** Unknown-`kid` single-flight refresh cooldown in milliseconds (default `30_000`). */
  readonly jwksRefreshCooldownMs?: number;
  /** Optional custom `fetch` implementation (for tests). */
  readonly fetch?: typeof fetch;
  /** Optional clock returning epoch milliseconds (for tests). */
  readonly nowMs?: () => number;
}

export type ConsoleOidcGovernanceRole = "owner" | "admin";

export interface VerifiedConsoleOidcHuman {
  readonly ok: true;
  readonly sub: string;
  readonly userId: string;
  readonly email: string;
  readonly name: string;
  readonly consoleOrgId: string;
  readonly mappedOrgId?: string;
  readonly orgRole: ConsoleOidcGovernanceRole;
  readonly expiresAtMs: number;
}

export interface ConsoleOidcFailure {
  readonly ok: false;
  readonly status: 401 | 403 | 503;
  readonly code:
    | "invalid_token"
    | "agent_not_allowed"
    | "insufficient_role"
    | "org_not_mapped"
    | "oidc_jwks_unavailable";
  readonly message: string;
  readonly retryable: boolean;
  readonly nextAction: string;
}

export type ConsoleOidcVerifyResult = VerifiedConsoleOidcHuman | ConsoleOidcFailure;

const ALLOWED_ALGS = new Set(["RS256", "ES256", "EdDSA"] as const);
type AllowedAlg = "RS256" | "ES256" | "EdDSA";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);
const FORBIDDEN_JSON_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const FORBIDDEN_HEADER_KEYS = ["crit", "jwk", "jku", "x5u", "x5c"] as const;
const FORBIDDEN_JWK_PRIVATE_KEYS = ["d", "p", "q", "dp", "dq", "qi", "oth", "k"] as const;
const IDENTIFIER_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,255}$/;
const ALLOWED_TYP_RE = /^(?:application\/)?(?:at\+jwt|jwt)$/i;
const JWKS_CONTENT_TYPE_RE = /^(?:application\/json|application\/jwk-set\+json)(?:\s*;|\s*$)/i;

const MAX_JWT_LENGTH = 8_192;
const MAX_JWKS_BYTES = 256 * 1024;
const MAX_JWKS_KEYS = 100;
const DEFAULT_CLOCK_SKEW_SECONDS = 30;
const DEFAULT_JWKS_TIMEOUT_MS = 5_000;
const DEFAULT_JWKS_CACHE_TTL_MS = 5 * 60 * 1_000;
const DEFAULT_JWKS_REFRESH_COOLDOWN_MS = 30 * 1_000;

const BETTER_AUTH_SESSION_COOKIES = new Set([
  "better-auth.session_token",
  "__secure-better-auth.session_token",
  "__host-better-auth.session_token",
  "better-auth.session_data",
  "__secure-better-auth.session_data",
  "__host-better-auth.session_data",
]);

class JwksUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "JwksUnavailableError";
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isSafeJsonValue(value: unknown, depth = 0): boolean {
  if (depth > 16) return false;
  if (Array.isArray(value)) return value.every((item) => isSafeJsonValue(item, depth + 1));
  if (isPlainObject(value)) {
    for (const key of Object.keys(value)) {
      if (FORBIDDEN_JSON_KEYS.has(key)) return false;
      if (!isSafeJsonValue(value[key], depth + 1)) return false;
    }
    return true;
  }
  return (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  );
}

function isValidOidcUrl(raw: string, allowLoopbackHttp: boolean): boolean {
  if (typeof raw !== "string" || raw.length === 0 || raw.includes("?") || raw.includes("#")) {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  const schemeOk =
    parsed.protocol === "https:" ||
    (allowLoopbackHttp && parsed.protocol === "http:" && LOOPBACK_HOSTS.has(parsed.hostname));
  if (!schemeOk || parsed.username || parsed.password || parsed.search || parsed.hash) {
    return false;
  }
  return parsed.href === raw || (parsed.pathname === "/" && parsed.origin === raw);
}

function decodeBase64UrlStrict(segment: string): Buffer {
  if (!/^[A-Za-z0-9_-]+$/.test(segment) || segment.length % 4 === 1) {
    throw new Error("Invalid base64url segment");
  }
  const bytes = Buffer.from(segment, "base64url");
  if (bytes.toString("base64url") !== segment) {
    throw new Error("Non-canonical base64url segment");
  }
  return bytes;
}

function decodeJwtObject(segment: string): Record<string, unknown> {
  const bytes = decodeBase64UrlStrict(segment);
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const parsed: unknown = JSON.parse(text);
  if (!isPlainObject(parsed) || !isSafeJsonValue(parsed)) {
    throw new Error("Invalid JWT JSON object");
  }
  return parsed;
}

function isPositiveSafeTimestamp(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function isValidSubject(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > 256) return false;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) return false;
  }
  return true;
}

function invalidToken(
  message = "Invalid or expired Console OIDC Bearer token.",
): ConsoleOidcFailure {
  return {
    ok: false,
    status: 401,
    code: "invalid_token",
    message,
    retryable: false,
    nextAction:
      "Supply a valid, unexpired Console OIDC Bearer JWT for this Action Ledger instance.",
  };
}

export function extractBearerToken(header: string | null | undefined): string | null {
  if (!header) return null;
  const match = /^Bearer[ \t]+([A-Za-z0-9._~-]+)$/i.exec(header.trim());
  return match?.[1] ?? null;
}

export function hasBetterAuthSessionCookie(headers: Headers): boolean {
  const raw = headers.get("cookie");
  if (!raw) return false;
  for (const part of raw.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim().toLowerCase();
    if (BETTER_AUTH_SESSION_COOKIES.has(name)) return true;
  }
  return false;
}

function normalizeOrgMap(
  input: ReadonlyMap<string, string> | Readonly<Record<string, string>>,
): ReadonlyMap<string, string> {
  const map = new Map<string, string>();
  const entries =
    input instanceof Map
      ? Array.from(input.entries())
      : Object.entries(input as Record<string, unknown>);
  for (const [consoleOrgId, actionLedgerOrgId] of entries) {
    if (
      FORBIDDEN_JSON_KEYS.has(consoleOrgId) ||
      typeof consoleOrgId !== "string" ||
      typeof actionLedgerOrgId !== "string" ||
      !IDENTIFIER_RE.test(consoleOrgId) ||
      !IDENTIFIER_RE.test(actionLedgerOrgId)
    ) {
      throw new RangeError(
        "ACTION_LEDGER_CONSOLE_OIDC_ORG_MAP_JSON entries must map valid org ID strings to valid org ID strings.",
      );
    }
    map.set(consoleOrgId, actionLedgerOrgId);
  }
  return map;
}

export function parseConsoleOidcOrgMapJson(raw: string): ReadonlyMap<string, string> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new RangeError("ACTION_LEDGER_CONSOLE_OIDC_ORG_MAP_JSON must be valid JSON.");
  }
  if (!isPlainObject(parsed) || !isSafeJsonValue(parsed)) {
    throw new RangeError(
      "ACTION_LEDGER_CONSOLE_OIDC_ORG_MAP_JSON must be a JSON object mapping Console org IDs to Action Ledger org IDs.",
    );
  }
  return normalizeOrgMap(parsed as Record<string, string>);
}

export function readConsoleOidcConfigFromEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
): ConsoleOidcConfig | undefined {
  const issuer = env["ACTION_LEDGER_CONSOLE_OIDC_ISSUER"]?.trim();
  const audience = env["ACTION_LEDGER_CONSOLE_OIDC_AUDIENCE"]?.trim();
  const jwksUrl = env["ACTION_LEDGER_CONSOLE_OIDC_JWKS_URL"]?.trim();
  const orgMapRaw = env["ACTION_LEDGER_CONSOLE_OIDC_ORG_MAP_JSON"]?.trim();

  if (!issuer && !audience && !jwksUrl && !orgMapRaw) {
    return undefined;
  }
  if (!issuer || !audience) {
    throw new RangeError(
      "Partial Console OIDC config: both ACTION_LEDGER_CONSOLE_OIDC_ISSUER and ACTION_LEDGER_CONSOLE_OIDC_AUDIENCE are required.",
    );
  }

  const nodeEnv = env["NODE_ENV"]?.trim().toLowerCase();
  const vercelEnv = env["VERCEL_ENV"]?.trim().toLowerCase();
  const allowLoopbackHttp = nodeEnv !== "production" && vercelEnv !== "production";
  const orgMap = orgMapRaw ? parseConsoleOidcOrgMapJson(orgMapRaw) : undefined;

  if (!isValidOidcUrl(issuer, allowLoopbackHttp)) {
    throw new RangeError(
      "ACTION_LEDGER_CONSOLE_OIDC_ISSUER must be a canonical HTTPS URL (loopback HTTP allowed only outside production).",
    );
  }
  if (!isValidOidcUrl(audience, allowLoopbackHttp)) {
    throw new RangeError(
      "ACTION_LEDGER_CONSOLE_OIDC_AUDIENCE must be a canonical HTTPS URI (loopback HTTP allowed only outside production).",
    );
  }
  if (jwksUrl && !isValidOidcUrl(jwksUrl, allowLoopbackHttp)) {
    throw new RangeError(
      "ACTION_LEDGER_CONSOLE_OIDC_JWKS_URL must be a canonical HTTPS URL (loopback HTTP allowed only outside production).",
    );
  }

  return {
    issuer,
    audience,
    ...(jwksUrl ? { jwksUrl } : {}),
    ...(orgMap ? { orgMap } : {}),
    allowLoopbackHttp,
  };
}

function validateJwksArray(keys: unknown): readonly ConsoleOidcJwk[] {
  if (!Array.isArray(keys) || keys.length > MAX_JWKS_KEYS) {
    throw new Error("Invalid JWKS key array");
  }
  for (const item of keys) {
    if (!isPlainObject(item) || !isSafeJsonValue(item)) {
      throw new Error("Invalid JWK entry");
    }
  }
  return keys as ConsoleOidcJwk[];
}

function selectPublicKey(keys: readonly ConsoleOidcJwk[], kid: string, alg: AllowedAlg): KeyObject {
  const matches = keys.filter((k) => k.kid === kid);
  if (matches.length !== 1) {
    throw new Error("Unknown or ambiguous kid");
  }
  const key = matches[0]!;
  const rec = key as Record<string, unknown>;
  for (const forbidden of FORBIDDEN_JWK_PRIVATE_KEYS) {
    if (Object.hasOwn(rec, forbidden) && rec[forbidden] !== undefined) {
      throw new Error("Private or symmetric JWK material forbidden");
    }
  }
  if (key.use !== undefined && key.use !== "sig") {
    throw new Error("Invalid JWK use");
  }
  if (key.alg !== undefined && key.alg !== alg) {
    throw new Error("JWK alg mismatch");
  }
  if (
    key.key_ops !== undefined &&
    (!Array.isArray(key.key_ops) ||
      key.key_ops.length === 0 ||
      !key.key_ops.every((op) => op === "verify"))
  ) {
    throw new Error("Invalid JWK key_ops");
  }

  if (alg === "RS256") {
    if (key.kty !== "RSA" || typeof key.n !== "string" || typeof key.e !== "string") {
      throw new Error("Invalid RSA JWK");
    }
    const expBytes = decodeBase64UrlStrict(key.e);
    if (expBytes.length === 0 || expBytes[0] === 0) {
      throw new Error("Invalid RSA exponent");
    }
    const exponent = BigInt(`0x${expBytes.toString("hex")}`);
    if (exponent < 65537n || exponent % 2n !== 1n) {
      throw new Error("Weak RSA exponent");
    }
    const pub = createPublicKey({ key, format: "jwk" });
    if (pub.asymmetricKeyType !== "rsa" || (pub.asymmetricKeyDetails?.modulusLength ?? 0) < 2048) {
      throw new Error("Weak RSA key");
    }
    return pub;
  }

  if (alg === "ES256") {
    if (key.kty !== "EC" || key.crv !== "P-256") {
      throw new Error("Invalid EC JWK");
    }
    const pub = createPublicKey({ key, format: "jwk" });
    if (pub.asymmetricKeyType !== "ec" || pub.asymmetricKeyDetails?.namedCurve !== "prime256v1") {
      throw new Error("Invalid EC curve");
    }
    return pub;
  }

  if (key.kty !== "OKP" || (key.crv !== "Ed25519" && key.crv !== "Ed448")) {
    throw new Error("Invalid EdDSA JWK");
  }
  const pub = createPublicKey({ key, format: "jwk" });
  if (pub.asymmetricKeyType !== "ed25519" && pub.asymmetricKeyType !== "ed448") {
    throw new Error("Invalid EdDSA key");
  }
  return pub;
}

function verifySignature(
  alg: AllowedAlg,
  publicKey: KeyObject,
  signingInput: Buffer,
  signature: Buffer,
): boolean {
  if (alg === "RS256") {
    return verify("sha256", signingInput, publicKey, signature);
  }
  if (alg === "ES256") {
    if (signature.length !== 64) return false;
    return verify("sha256", signingInput, { key: publicKey, dsaEncoding: "ieee-p1363" }, signature);
  }
  const expectedLen = publicKey.asymmetricKeyType === "ed448" ? 114 : 64;
  if (signature.length !== expectedLen) return false;
  return verify(null, signingInput, publicKey, signature);
}

async function fetchRemoteJwks(
  jwksUrl: string,
  fetcher: typeof fetch,
  timeoutMs: number,
): Promise<readonly ConsoleOidcJwk[]> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new JwksUnavailableError("JWKS fetch timed out"));
    }, timeoutMs);
    timer.unref?.();
  });

  const loadPromise = (async (): Promise<readonly ConsoleOidcJwk[]> => {
    let response: Response;
    try {
      response = await fetcher(jwksUrl, {
        method: "GET",
        redirect: "error",
        headers: { accept: "application/jwk-set+json, application/json" },
        signal: controller.signal,
      });
    } catch {
      throw new JwksUnavailableError("JWKS network request failed");
    }

    if (response.redirected || !response.ok) {
      throw new JwksUnavailableError(`JWKS HTTP ${response.status}`);
    }
    const contentType = response.headers.get("content-type") ?? "";
    if (!JWKS_CONTENT_TYPE_RE.test(contentType)) {
      throw new JwksUnavailableError("JWKS unexpected content-type");
    }
    const declaredLen = Number(response.headers.get("content-length") ?? "0");
    if (Number.isFinite(declaredLen) && declaredLen > MAX_JWKS_BYTES) {
      throw new JwksUnavailableError("JWKS exceeds size cap");
    }
    if (!response.body) {
      throw new JwksUnavailableError("JWKS empty response body");
    }

    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        totalBytes += value.byteLength;
        if (totalBytes > MAX_JWKS_BYTES) {
          await reader.cancel();
          throw new JwksUnavailableError("JWKS exceeds size cap");
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }

    let parsed: unknown;
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
      parsed = JSON.parse(text);
    } catch {
      throw new JwksUnavailableError("JWKS response is not valid UTF-8 JSON");
    }
    if (!isPlainObject(parsed) || !isSafeJsonValue(parsed)) {
      throw new JwksUnavailableError("JWKS response is not a safe JSON object");
    }
    try {
      return validateJwksArray(parsed["keys"]);
    } catch {
      throw new JwksUnavailableError("JWKS response contains invalid keys array");
    }
  })();

  try {
    return await Promise.race([loadPromise, timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function createConsoleOidcVerifier(cfg: ConsoleOidcConfig) {
  const allowLoopbackHttp = cfg.allowLoopbackHttp === true;
  if (!isValidOidcUrl(cfg.issuer, allowLoopbackHttp)) {
    throw new RangeError("Console OIDC issuer must be a canonical HTTPS URL");
  }
  if (!isValidOidcUrl(cfg.audience, allowLoopbackHttp)) {
    throw new RangeError("Console OIDC audience must be a canonical HTTPS URI");
  }

  const jwksUrl = cfg.jwksUrl ?? `${cfg.issuer.replace(/\/+$/, "")}/.well-known/jwks.json`;
  if (!cfg.jwks && !isValidOidcUrl(jwksUrl, allowLoopbackHttp)) {
    throw new RangeError("Console OIDC jwksUrl must be a canonical HTTPS URL");
  }
  const staticKeys = cfg.jwks ? validateJwksArray(cfg.jwks.keys) : null;
  const orgMap = cfg.orgMap ? normalizeOrgMap(cfg.orgMap) : null;

  const clockSkewSeconds = cfg.clockSkewSeconds ?? DEFAULT_CLOCK_SKEW_SECONDS;
  if (!Number.isInteger(clockSkewSeconds) || clockSkewSeconds < 0 || clockSkewSeconds > 60) {
    throw new RangeError("clockSkewSeconds must be an integer between 0 and 60");
  }
  const jwksTimeoutMs = cfg.jwksTimeoutMs ?? DEFAULT_JWKS_TIMEOUT_MS;
  if (!Number.isSafeInteger(jwksTimeoutMs) || jwksTimeoutMs < 1 || jwksTimeoutMs > 30_000) {
    throw new RangeError("jwksTimeoutMs must be between 1 and 30000");
  }
  const jwksCacheTtlMs = cfg.jwksCacheTtlMs ?? DEFAULT_JWKS_CACHE_TTL_MS;
  if (!Number.isFinite(jwksCacheTtlMs) || jwksCacheTtlMs < 0) {
    throw new RangeError("jwksCacheTtlMs must be a non-negative finite number");
  }
  const jwksRefreshCooldownMs = cfg.jwksRefreshCooldownMs ?? DEFAULT_JWKS_REFRESH_COOLDOWN_MS;
  if (!Number.isFinite(jwksRefreshCooldownMs) || jwksRefreshCooldownMs < 0) {
    throw new RangeError("jwksRefreshCooldownMs must be a non-negative finite number");
  }

  const fetcher = cfg.fetch ?? fetch;
  const nowMs = cfg.nowMs ?? (() => Date.now());

  let cachedKeys: readonly ConsoleOidcJwk[] | null = null;
  let fetchedAtMs = -Infinity;
  let lastAttemptAtMs = -Infinity;
  let inflight: Promise<readonly ConsoleOidcJwk[]> | null = null;

  async function resolveKeys(kid: string): Promise<readonly ConsoleOidcJwk[]> {
    if (staticKeys) return staticKeys;

    const currentMs = nowMs();
    const keysSnapshot = cachedKeys;
    const cacheFresh = keysSnapshot !== null && currentMs - fetchedAtMs < jwksCacheTtlMs;
    if (cacheFresh && keysSnapshot.some((k) => k.kid === kid)) {
      return keysSnapshot;
    }
    if (inflight) {
      return inflight;
    }
    if (currentMs - lastAttemptAtMs < jwksRefreshCooldownMs) {
      if (cacheFresh) {
        return keysSnapshot;
      }
      throw new JwksUnavailableError("JWKS refresh cooldown active");
    }

    lastAttemptAtMs = currentMs;
    const pending = fetchRemoteJwks(jwksUrl, fetcher, jwksTimeoutMs)
      .then((keys) => {
        cachedKeys = keys;
        fetchedAtMs = nowMs();
        return keys;
      })
      .finally(() => {
        inflight = null;
      });
    inflight = pending;
    return pending;
  }

  async function verifyBearerToken(token: string): Promise<ConsoleOidcVerifyResult> {
    if (typeof token !== "string" || token.length === 0 || token.length > MAX_JWT_LENGTH) {
      return invalidToken();
    }
    const parts = token.split(".");
    if (parts.length !== 3) {
      return invalidToken();
    }

    let header: Record<string, unknown>;
    let payload: Record<string, unknown>;
    let signature: Buffer;
    try {
      header = decodeJwtObject(parts[0]!);
      payload = decodeJwtObject(parts[1]!);
      signature = decodeBase64UrlStrict(parts[2]!);
    } catch {
      return invalidToken();
    }

    const rawAlg = header["alg"];
    if (typeof rawAlg !== "string" || !ALLOWED_ALGS.has(rawAlg as AllowedAlg)) {
      return invalidToken();
    }
    const alg = rawAlg as AllowedAlg;

    const kid = header["kid"];
    if (typeof kid !== "string" || kid.length === 0 || kid.length > 256) {
      return invalidToken();
    }
    for (const forbidden of FORBIDDEN_HEADER_KEYS) {
      if (Object.hasOwn(header, forbidden)) {
        return invalidToken();
      }
    }
    const typ = header["typ"];
    if (typ !== undefined && (typeof typ !== "string" || !ALLOWED_TYP_RE.test(typ))) {
      return invalidToken();
    }

    if (payload["iss"] !== cfg.issuer) {
      return invalidToken();
    }
    const aud = payload["aud"];
    const audMatches =
      aud === cfg.audience ||
      (Array.isArray(aud) &&
        aud.length > 0 &&
        aud.every((entry) => typeof entry === "string") &&
        aud.includes(cfg.audience));
    if (!audMatches) {
      return invalidToken();
    }

    const nowSec = Math.floor(nowMs() / 1000);
    const exp = payload["exp"];
    if (!isPositiveSafeTimestamp(exp) || nowSec >= exp + clockSkewSeconds) {
      return invalidToken();
    }
    const nbf = payload["nbf"];
    if (
      nbf !== undefined &&
      (!isPositiveSafeTimestamp(nbf) || nbf >= exp || nbf > nowSec + clockSkewSeconds)
    ) {
      return invalidToken();
    }
    const iat = payload["iat"];
    if (
      iat !== undefined &&
      (!isPositiveSafeTimestamp(iat) || iat >= exp || iat > nowSec + clockSkewSeconds)
    ) {
      return invalidToken();
    }

    const sub = payload["sub"];
    const consoleOrgId = payload["org_id"];
    if (
      !isValidSubject(sub) ||
      typeof consoleOrgId !== "string" ||
      !IDENTIFIER_RE.test(consoleOrgId)
    ) {
      return invalidToken();
    }

    let keys: readonly ConsoleOidcJwk[];
    try {
      keys = await resolveKeys(kid);
    } catch (err) {
      if (err instanceof JwksUnavailableError) {
        return {
          ok: false,
          status: 503,
          code: "oidc_jwks_unavailable",
          message: "Console OIDC signing keys are temporarily unavailable.",
          retryable: true,
          nextAction: "Retry shortly once the Console JWKS endpoint is reachable.",
        };
      }
      return invalidToken();
    }

    let publicKey: KeyObject;
    try {
      publicKey = selectPublicKey(keys, kid, alg);
    } catch {
      return invalidToken();
    }

    const signingInput = Buffer.from(`${parts[0]}.${parts[1]}`, "ascii");
    let sigValid = false;
    try {
      sigValid = verifySignature(alg, publicKey, signingInput, signature);
    } catch {
      sigValid = false;
    }
    if (!sigValid) {
      return invalidToken();
    }

    // Strict Human-Only / Anti-Self-Approval invariant (checked only after cryptographic verification).
    if (payload["actor_kind"] !== "person") {
      return {
        ok: false,
        status: 403,
        code: "agent_not_allowed",
        message:
          "Only verified human actors (actor_kind=person) can perform approval or governance actions.",
        retryable: false,
        nextAction: "Have an authenticated human complete this step in Cockpit, Console, or Slack.",
      };
    }

    const rawOrgRole = payload["org_role"];
    if (
      typeof rawOrgRole !== "string" ||
      rawOrgRole.trim().length === 0 ||
      rawOrgRole.length > 64
    ) {
      return invalidToken("Console OIDC token is missing a valid org_role claim.");
    }
    if (rawOrgRole !== "owner" && rawOrgRole !== "admin") {
      return {
        ok: false,
        status: 403,
        code: "insufficient_role",
        message: `Console role '${rawOrgRole}' is not permitted for governance actions.`,
        retryable: false,
        nextAction: "Request an organization owner or admin to complete this action.",
      };
    }

    let mappedOrgId: string | undefined;
    if (orgMap) {
      mappedOrgId = orgMap.get(consoleOrgId);
      if (!mappedOrgId) {
        return {
          ok: false,
          status: 403,
          code: "org_not_mapped",
          message: "Console organization is not authorized for this Action Ledger instance.",
          retryable: false,
          nextAction:
            "Map this Console organization in ACTION_LEDGER_CONSOLE_OIDC_ORG_MAP_JSON or switch organizations.",
        };
      }
    }

    const userId = `console:${sub}`;
    const email = typeof payload["email"] === "string" ? payload["email"].trim() : "";
    const rawName = typeof payload["name"] === "string" ? payload["name"].trim() : "";
    const name = rawName || email || userId;

    return {
      ok: true,
      sub,
      userId,
      email,
      name,
      consoleOrgId,
      ...(mappedOrgId !== undefined ? { mappedOrgId } : {}),
      orgRole: rawOrgRole,
      expiresAtMs: exp * 1000,
    };
  }

  return {
    jwksUrl,
    verifyBearerToken,
  };
}

export type ConsoleOidcOrgCheckResult =
  | { readonly ok: true; readonly role: ConsoleOidcGovernanceRole }
  | {
      readonly ok: false;
      readonly status: 403 | 404;
      readonly code: "org_mismatch" | "not_found" | "insufficient_role";
      readonly message: string;
      readonly nextAction: string;
    };

export function checkConsoleOidcOrgScope(params: {
  readonly orgId: string;
  readonly consoleOrgId: string | undefined;
  readonly mappedOrgId: string | undefined;
  readonly orgRole: string | undefined;
  readonly orgRow: { readonly id: string; readonly slug: string } | null;
  readonly allowedRoles: readonly ("owner" | "admin" | "approver" | "viewer")[];
}): ConsoleOidcOrgCheckResult {
  if (!params.consoleOrgId) {
    return {
      ok: false,
      status: 403,
      code: "org_mismatch",
      message: "Console token is missing an authorized organization scope.",
      nextAction: "Re-authenticate with an organization-scoped Console session.",
    };
  }
  if (params.mappedOrgId !== undefined) {
    if (params.mappedOrgId !== params.orgId) {
      return {
        ok: false,
        status: 403,
        code: "org_mismatch",
        message: "Console token is not authorized for this organization.",
        nextAction: "Switch to the authorized organization or verify the org mapping.",
      };
    }
    if (!params.orgRow) {
      return {
        ok: false,
        status: 404,
        code: "not_found",
        message: "Organization or resource not found.",
        nextAction: "Verify the organization ID and membership.",
      };
    }
  } else {
    if (!params.orgRow) {
      if (params.orgId !== params.consoleOrgId) {
        return {
          ok: false,
          status: 403,
          code: "org_mismatch",
          message: "Console token is not authorized for this organization.",
          nextAction: "Switch to the authorized organization in Console.",
        };
      }
      return {
        ok: false,
        status: 404,
        code: "not_found",
        message: "Organization or resource not found.",
        nextAction: "Verify the organization ID and membership.",
      };
    }
    if (params.orgRow.id !== params.consoleOrgId && params.orgRow.slug !== params.consoleOrgId) {
      return {
        ok: false,
        status: 403,
        code: "org_mismatch",
        message: "Console token is not authorized for this organization.",
        nextAction: "Switch to the authorized organization in Console.",
      };
    }
  }
  if (params.orgRole !== "owner" && params.orgRole !== "admin") {
    return {
      ok: false,
      status: 403,
      code: "insufficient_role",
      message: `Console role '${params.orgRole ?? "unknown"}' is not permitted to perform this operation.`,
      nextAction: "Request an organization owner or admin to complete this action.",
    };
  }
  if (!params.allowedRoles.includes(params.orgRole)) {
    return {
      ok: false,
      status: 403,
      code: "insufficient_role",
      message: `Role '${params.orgRole}' is not permitted to perform this operation.`,
      nextAction: "Request an approver or org owner to complete this action.",
    };
  }
  return { ok: true, role: params.orgRole };
}

export type ConsoleOidcVerifier = ReturnType<typeof createConsoleOidcVerifier>;
