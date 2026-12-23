import {
  ARCHWAY_API_VERSION,
  ARCHWAY_VERSION_HEADER,
  ATTESTATION_MODES,
  CanonicalizationError,
  CompleteActionInputSchema,
  DecideActionInputSchema,
  FEEDBACK_SIGNALS,
  KillSwitchInputSchema,
  PolicyRulesArraySchema,
  ProposeActionInputSchema,
  ReconcileActionInputSchema,
  RecordActionInputSchema,
  RecordFeedbackInputSchema,
  UpdateOutcomeInputSchema,
  formatFeedbackAsMarkdown,
  type ActionStatus,
  type AttestationMode,
  type FeedbackEntry,
  type FeedbackSignal,
  type RefusalEnvelope,
} from "@archwayai/action-ledger-core";
import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { z } from "zod";
import type { ActionLedgerAuth, AgentPrincipal, HumanPrincipal } from "./auth.ts";
import { ServiceError, type ActionLedgerService } from "./service.ts";
import { handleSlackInteraction } from "./slack.ts";

export interface AppOptions {
  readonly auth: ActionLedgerAuth;
  readonly service: ActionLedgerService;
  readonly cockpitOrigin: string;
  readonly origin?: string;
  readonly trustedOrigins?: readonly string[];
  readonly slackSigningSecret?: string;
  /** Disable long-lived SSE streams on serverless runtimes (returns 204 after auth check). */
  readonly disableSse?: boolean;
}

const MAX_JSON_BODY_BYTES = 1024 * 1024;
const MAX_SLACK_BODY_BYTES = 256 * 1024;
const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

const CreateApiKeySchema = z.object({
  name: z.string().min(1).max(120),
  agentId: z.string().min(1).max(120),
  env: z.enum(["live", "dev"]).optional(),
});

const UpdatePolicySchema = z.object({
  rules: PolicyRulesArraySchema,
});

const VerifyWarrantSchema = z.object({
  warrant: z.string().min(16),
});

function parseNonNegIntQuery(raw: string | undefined, name: string): number | undefined {
  if (raw === undefined || raw === "") return undefined;
  if (!/^\d+$/.test(raw)) {
    throw new ServiceError(400, {
      code: "validation_error",
      message: `Query parameter '${name}' must be a non-negative integer.`,
      retryable: false,
      next_action: `Pass a valid non-negative integer for '${name}'.`,
    });
  }
  const n = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(n)) {
    throw new ServiceError(400, {
      code: "validation_error",
      message: `Query parameter '${name}' is out of range.`,
      retryable: false,
      next_action: `Pass a safe integer for '${name}'.`,
    });
  }
  return n;
}

function refusal(c: Context, status: number, env: RefusalEnvelope) {
  return c.json(env, status as 400 | 401 | 403 | 404 | 409 | 413 | 415 | 500 | 503);
}

async function readTextWithLimit(req: Request, maxBytes: number): Promise<string> {
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new ServiceError(413, {
      code: "payload_too_large",
      message: `Request body exceeds maximum allowed size (${maxBytes} bytes).`,
      retryable: false,
      next_action: "Reduce request payload size and retry.",
    });
  }
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new ServiceError(413, {
          code: "payload_too_large",
          message: `Request body exceeds maximum allowed size (${maxBytes} bytes).`,
          retryable: false,
          next_action: "Reduce request payload size and retry.",
        });
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function parseJson<T>(c: Context, schema: z.ZodType<T>): Promise<T> {
  const ct = c.req.header("content-type") ?? "";
  if (!/^application\/json(?:\s*;|$)/i.test(ct.trim())) {
    throw new ServiceError(415, {
      code: "unsupported_media_type",
      message: "Content-Type must be application/json.",
      retryable: false,
      next_action: "Send the request with header `Content-Type: application/json`.",
    });
  }
  const text = await readTextWithLimit(c.req.raw, MAX_JSON_BODY_BYTES);
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ServiceError(400, {
      code: "invalid_json",
      message: "Request body must be valid JSON.",
      retryable: false,
      next_action: "Send a valid application/json body.",
    });
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new ServiceError(400, {
      code: "validation_error",
      message: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
      retryable: false,
      next_action: "Fix the request fields and retry.",
      details: { issues: parsed.error.issues },
    });
  }
  return parsed.data;
}

function formatFeedbackResponse(
  c: Context,
  items: readonly FeedbackEntry[],
  formatRaw: string | undefined,
) {
  const format = (formatRaw ?? "json").toLowerCase();
  if (format === "markdown" || format === "md") {
    return c.text(formatFeedbackAsMarkdown(items), 200, {
      "content-type": "text/markdown; charset=utf-8",
    });
  }
  if (format === "jsonl" || format === "ndjson") {
    const body = items.map((item) => JSON.stringify(item)).join("\n");
    return c.text(body ? `${body}\n` : "", 200, {
      "content-type": "application/x-ndjson; charset=utf-8",
    });
  }
  return c.json({ feedback: items });
}

function parseFeedbackFilters(c: Context) {
  const action = c.req.query("action")?.trim() || undefined;
  const agentId = c.req.query("agentId")?.trim() || undefined;
  const rawSignal = c.req.query("signal")?.trim() || undefined;
  let signal: FeedbackSignal | undefined;
  if (rawSignal) {
    if (!(FEEDBACK_SIGNALS as readonly string[]).includes(rawSignal)) {
      throw new ServiceError(400, {
        code: "validation_error",
        message: `Query parameter 'signal' must be one of: ${FEEDBACK_SIGNALS.join(", ")}.`,
        retryable: false,
        next_action: "Pass a valid feedback signal filter.",
      });
    }
    signal = rawSignal as FeedbackSignal;
  }
  const format = c.req.query("format")?.trim() || undefined;
  const defaultLimit = format === "markdown" || format === "md" ? 5 : 50;
  const limit = parseNonNegIntQuery(c.req.query("limit"), "limit") ?? defaultLimit;
  return {
    ...(action ? { action } : {}),
    ...(agentId ? { agentId } : {}),
    ...(signal ? { signal } : {}),
    limit,
    format,
  };
}

export function createApp(opts: AppOptions) {
  const app = new Hono();
  const normalizedCockpitOrigin = new URL(opts.cockpitOrigin).origin;
  const trustedOrigins = new Set(
    [normalizedCockpitOrigin, opts.origin, ...(opts.trustedOrigins ?? [])]
      .filter((o): o is string => Boolean(o))
      .map((o) => new URL(o).origin),
  );

  app.use(
    "*",
    cors({
      origin: (reqOrigin) =>
        reqOrigin && trustedOrigins.has(reqOrigin) ? reqOrigin : normalizedCockpitOrigin,
      credentials: true,
      allowHeaders: ["content-type", "authorization", "idempotency-key"],
      allowMethods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    }),
  );

  app.use("/v1/*", async (c, next) => {
    await next();
    c.header(ARCHWAY_VERSION_HEADER, ARCHWAY_API_VERSION);
    c.header("cache-control", "no-store");
  });

  app.onError((err, c) => {
    if (err instanceof ServiceError) {
      return refusal(c, err.status, err.envelope);
    }
    if (err instanceof CanonicalizationError) {
      return refusal(c, 400, {
        code: "invalid_canonical_payload",
        message: err.message,
        retryable: false,
        next_action: "Remove non-JSON values (-0, unsafe integers, lone surrogates) and retry.",
        details: { canonicalCode: err.code, path: err.path },
      });
    }
    return refusal(c, 500, {
      code: "internal_error",
      message: "An unexpected server error occurred.",
      retryable: true,
      next_action: "Retry with the same Idempotency-Key.",
    });
  });

  async function requireAgent(
    c: Context,
    requiredScope: "actions:write" | "actions:read" | "receipts:read",
  ): Promise<AgentPrincipal> {
    const agent = await opts.auth.resolveAgent(c.req.raw.headers);
    if (!agent) {
      throw new ServiceError(401, {
        code: "invalid_api_key",
        message: "Valid Bearer agent API key required (`Authorization: Bearer al_...`).",
        retryable: false,
        next_action: "Supply an active Action Ledger agent API key.",
      });
    }
    if (!agent.scopes.includes(requiredScope)) {
      throw new ServiceError(403, {
        code: "insufficient_scope",
        message: `API key lacks required scope '${requiredScope}'.`,
        retryable: false,
        next_action: "Mint an API key with the required scope in Cockpit /controls.",
      });
    }
    return agent;
  }

  async function requireHuman(c: Context): Promise<HumanPrincipal> {
    const authHeader = c.req.header("authorization")?.trim() ?? "";
    if (/^Bearer\s+al_/i.test(authHeader)) {
      throw new ServiceError(403, {
        code: "agent_not_allowed",
        message:
          "Agents and machine API keys cannot perform human approval or governance control actions.",
        retryable: false,
        next_action: "Have an authenticated human complete this step in Cockpit or Slack.",
      });
    }

    if (authHeader.length > 0) {
      // Non-cookie Authorization path (Console OIDC Bearer JWT):
      // - Dual credentials (session cookie + Authorization) fail closed with 401 inside resolveHumanAuth.
      // - Cookie CSRF Origin/Sec-Fetch-Site checks do not apply to non-cookie Bearer requests.
      // - Unconfigured OIDC fails closed with 401 human_session_required (never falls back to cookies).
      const resolved = await opts.auth.resolveHumanAuth(c.req.raw.headers);
      if (!resolved.ok) {
        throw new ServiceError(resolved.status, {
          code: resolved.code,
          message: resolved.message,
          retryable: resolved.retryable,
          next_action: resolved.nextAction,
        });
      }
      return resolved.human;
    }

    if (MUTATING_METHODS.has(c.req.method.toUpperCase())) {
      const secFetchSite = c.req.header("sec-fetch-site")?.toLowerCase();
      if (secFetchSite === "cross-site") {
        throw new ServiceError(403, {
          code: "csrf_origin_refused",
          message: "Cross-site state-changing request refused.",
          retryable: false,
          next_action: "Submit human governance actions only from the trusted Cockpit origin.",
        });
      }
      const reqOrigin = c.req.header("origin");
      if (!reqOrigin || !trustedOrigins.has(reqOrigin)) {
        throw new ServiceError(403, {
          code: "csrf_origin_refused",
          message: "Missing or untrusted Origin header on cookie-authenticated mutation.",
          retryable: false,
          next_action:
            "Send mutating requests from the configured Cockpit or Action Ledger origin.",
        });
      }
    }

    const resolved = await opts.auth.resolveHumanAuth(c.req.raw.headers);
    if (!resolved.ok) {
      throw new ServiceError(resolved.status, {
        code: resolved.code,
        message: resolved.message,
        retryable: resolved.retryable,
        next_action: resolved.nextAction,
      });
    }
    return resolved.human;
  }

  app.get("/health", (c) =>
    c.json({ ok: true, version: ARCHWAY_API_VERSION, service: "action-ledger" }),
  );

  app.get("/v1/openapi.json", (c) =>
    c.json({
      openapi: "3.1.0",
      info: { title: "Archway Action Ledger API", version: ARCHWAY_API_VERSION },
      paths: {
        "/v1/actions": { post: { summary: "Propose a governed action (machine)" } },
        "/v1/actions/record": {
          post: {
            summary: "Record a pre-approved/observed action or decision with outcome (machine)",
          },
        },
        "/v1/actions/{id}": {
          get: { summary: "Inspect action status, warrant, and receipts (machine)" },
        },
        "/v1/actions/{id}/complete": {
          post: { summary: "Consume single-use warrant & seal outcome receipt (machine)" },
        },
        "/v1/actions/{id}/outcome": {
          post: {
            summary: "Attach or update delayed real-world outcome & trace pointer (machine)",
          },
        },
        "/v1/attention": {
          get: {
            summary: "Fetch pending approval attention count for the caller organization (machine)",
          },
        },
        "/v1/feedback": {
          get: {
            summary:
              "Fetch human reinforcement/direction feedback as JSON, Markdown, or JSONL (machine)",
          },
        },
        "/v1/warrants/verify": {
          post: { summary: "Pre-flight verify warrant & kill-switch state (machine/proxy)" },
        },
        "/v1/receipts": {
          get: { summary: "List & verify hash-chained receipts for caller org (machine)" },
        },
        "/v1/orgs/{orgId}/actions/{id}/decide": {
          post: { summary: "Human-only approve/decline (Cockpit)" },
        },
        "/v1/orgs/{orgId}/actions/{id}/feedback": {
          post: { summary: "Human-only reinforce/direct/correct feedback on any action (Cockpit)" },
        },
        "/v1/orgs/{orgId}/feedback": {
          get: { summary: "Human-only list/export reinforcement feedback (JSON, Markdown, JSONL)" },
        },
        "/v1/orgs/{orgId}/actions/{id}/reconcile": {
          post: { summary: "Human-only reconcile outcome_unknown (Cockpit)" },
        },
        "/v1/webhooks/slack": { post: { summary: "Slack Model D interactive approval webhook" } },
      },
    }),
  );

  app.all("/api/auth/*", (c) => opts.auth.handler(c.req.raw));

  app.post("/v1/actions", async (c) => {
    const dryRun = c.req.query("dryRun") === "true" || c.req.query("dryRun") === "1";
    const agent = await requireAgent(c, dryRun ? "actions:read" : "actions:write");
    const body = await parseJson(c, ProposeActionInputSchema);
    if (dryRun) {
      const preview = await opts.service.previewAction(agent, body);
      return c.json(preview, 200);
    }
    const idempotencyKey = c.req.header("idempotency-key")?.trim() || undefined;
    const out = await opts.service.proposeAction(
      agent,
      body,
      idempotencyKey ? { idempotencyKey } : {},
    );
    const status =
      out.action.status === "denied" ? 403 : out.action.status === "pending_approval" ? 202 : 200;
    return c.json(out, status);
  });

  app.post("/v1/actions/record", async (c) => {
    const agent = await requireAgent(c, "actions:write");
    const body = await parseJson(c, RecordActionInputSchema);
    const idempotencyKey = c.req.header("idempotency-key")?.trim() || undefined;
    const out = await opts.service.recordAction(
      agent,
      body,
      idempotencyKey ? { idempotencyKey } : {},
    );
    return c.json(out, out.replayed ? 200 : 201);
  });

  app.get("/v1/actions/:id", async (c) => {
    const agent = await requireAgent(c, "actions:read");
    const out = await opts.service.getActionForAgent(agent, c.req.param("id"));
    return c.json(out);
  });

  app.post("/v1/actions/:id/complete", async (c) => {
    const agent = await requireAgent(c, "actions:write");
    const body = await parseJson(c, CompleteActionInputSchema);
    const out = await opts.service.completeAction(agent, c.req.param("id"), body);
    return c.json(out);
  });

  app.post("/v1/actions/:id/outcome", async (c) => {
    const agent = await requireAgent(c, "actions:write");
    const body = await parseJson(c, UpdateOutcomeInputSchema);
    const out = await opts.service.updateActionOutcome(agent, c.req.param("id"), body);
    return c.json(out);
  });

  app.get("/v1/attention", async (c) => {
    const agent = await requireAgent(c, "actions:read");
    if (c.req.query("orgId") !== undefined || c.req.query("org_id") !== undefined) {
      throw new ServiceError(400, {
        code: "validation_error",
        message:
          "Query parameter 'orgId' is not accepted; /v1/attention is scoped strictly to the authenticated API key's organization.",
        retryable: false,
        next_action: "Remove the 'orgId' query parameter and retry.",
      });
    }
    const summary = await opts.service.getAttentionSummary(agent.orgId);
    return c.json(summary);
  });

  app.get("/v1/feedback", async (c) => {
    const agent = await requireAgent(c, "actions:read");
    const filters = parseFeedbackFilters(c);
    const items = await opts.service.listFeedback(agent.orgId, filters);
    return formatFeedbackResponse(c, items, filters.format);
  });

  app.post("/v1/warrants/verify", async (c) => {
    const agent = await requireAgent(c, "actions:read");
    const body = await parseJson(c, VerifyWarrantSchema);
    const out = await opts.service.verifyWarrantPreFlight(agent, body.warrant);
    return c.json(out);
  });

  app.get("/v1/receipts", async (c) => {
    const agent = await requireAgent(c, "receipts:read");
    const actionId = c.req.query("actionId") || undefined;
    const afterSeq = parseNonNegIntQuery(c.req.query("afterSeq"), "afterSeq");
    const limit = parseNonNegIntQuery(c.req.query("limit"), "limit");
    const verifyParam = c.req.query("verify");
    const verify = verifyParam === "true" || verifyParam === "1";
    const out = await opts.service.listReceiptsWithSummary(agent.orgId, {
      ...(actionId ? { actionId } : {}),
      ...(afterSeq !== undefined ? { afterSeq } : {}),
      ...(limit !== undefined ? { limit } : {}),
      ...(verify ? { verify: true } : {}),
    });
    return c.json(out);
  });

  app.get("/v1/me", async (c) => {
    const human = await requireHuman(c);
    const orgs = await opts.service.listOrgsForHuman(human);
    return c.json({ user: human, orgs });
  });

  app.get("/v1/orgs/:orgId/actions", async (c) => {
    const human = await requireHuman(c);
    const statusParam = c.req.query("status") as ActionStatus | undefined;
    const rawAttestation = c.req.query("attestation")?.trim() || undefined;
    let attestation: AttestationMode | undefined;
    if (rawAttestation) {
      if (!(ATTESTATION_MODES as readonly string[]).includes(rawAttestation)) {
        throw new ServiceError(400, {
          code: "validation_error",
          message: `Query parameter 'attestation' must be one of: ${ATTESTATION_MODES.join(", ")}.`,
          retryable: false,
          next_action: "Pass a valid attestation filter.",
        });
      }
      attestation = rawAttestation as AttestationMode;
    }
    const pvRaw = c.req.query("policyViolation");
    const policyViolation = pvRaw === "true" ? true : pvRaw === "false" ? false : undefined;
    const limit = parseNonNegIntQuery(c.req.query("limit"), "limit");
    const actions = await opts.service.listActionsForHuman(human, c.req.param("orgId"), {
      ...(statusParam ? { status: statusParam } : {}),
      ...(attestation ? { attestation } : {}),
      ...(policyViolation !== undefined ? { policyViolation } : {}),
      ...(limit !== undefined ? { limit } : {}),
    });
    return c.json({ actions });
  });

  app.get("/v1/orgs/:orgId/actions/:id", async (c) => {
    const human = await requireHuman(c);
    const out = await opts.service.getActionForHuman(
      human,
      c.req.param("orgId"),
      c.req.param("id"),
    );
    return c.json(out);
  });

  app.post("/v1/orgs/:orgId/actions/:id/decide", async (c) => {
    const human = await requireHuman(c);
    const body = await parseJson(c, DecideActionInputSchema);
    const out = await opts.service.decideAction(
      human,
      c.req.param("orgId"),
      c.req.param("id"),
      body,
      { channel: "cockpit" },
    );
    return c.json(out);
  });

  app.post("/v1/orgs/:orgId/actions/:id/feedback", async (c) => {
    const human = await requireHuman(c);
    const body = await parseJson(c, RecordFeedbackInputSchema);
    const out = await opts.service.recordFeedback(
      human,
      c.req.param("orgId"),
      c.req.param("id"),
      body,
      { channel: "cockpit" },
    );
    return c.json(out, 201);
  });

  app.get("/v1/orgs/:orgId/feedback", async (c) => {
    const human = await requireHuman(c);
    const orgId = c.req.param("orgId");
    await opts.service.assertHumanMember(human, orgId);
    const filters = parseFeedbackFilters(c);
    const items = await opts.service.listFeedback(orgId, filters);
    return formatFeedbackResponse(c, items, filters.format);
  });

  app.post("/v1/orgs/:orgId/actions/:id/reconcile", async (c) => {
    const human = await requireHuman(c);
    const body = await parseJson(c, ReconcileActionInputSchema);
    const out = await opts.service.reconcileAction(
      human,
      c.req.param("orgId"),
      c.req.param("id"),
      body,
    );
    return c.json(out);
  });

  app.get("/v1/orgs/:orgId/receipts", async (c) => {
    const human = await requireHuman(c);
    const orgId = c.req.param("orgId");
    await opts.service.assertHumanMember(human, orgId);
    const actionId = c.req.query("actionId") || undefined;
    const afterSeq = parseNonNegIntQuery(c.req.query("afterSeq"), "afterSeq");
    const limit = parseNonNegIntQuery(c.req.query("limit"), "limit");
    const verifyParam = c.req.query("verify");
    const verify = verifyParam === "true" || verifyParam === "1";
    const out = await opts.service.listReceiptsWithSummary(orgId, {
      ...(actionId ? { actionId } : {}),
      ...(afterSeq !== undefined ? { afterSeq } : {}),
      ...(limit !== undefined ? { limit } : {}),
      ...(verify ? { verify: true } : {}),
    });
    return c.json(out);
  });

  app.get("/v1/orgs/:orgId/controls", async (c) => {
    const human = await requireHuman(c);
    const controls = await opts.service.getControlsForHuman(human, c.req.param("orgId"));
    return c.json(controls);
  });

  app.put("/v1/orgs/:orgId/policy", async (c) => {
    const human = await requireHuman(c);
    const body = await parseJson(c, UpdatePolicySchema);
    const out = await opts.service.updatePolicy(human, c.req.param("orgId"), body.rules);
    return c.json(out);
  });

  app.post("/v1/orgs/:orgId/kill-switches", async (c) => {
    const human = await requireHuman(c);
    const body = await parseJson(c, KillSwitchInputSchema);
    const out = await opts.service.engageKillSwitch(human, c.req.param("orgId"), body);
    return c.json(out, 201);
  });

  app.delete("/v1/orgs/:orgId/kill-switches/:switchId", async (c) => {
    const human = await requireHuman(c);
    const out = await opts.service.releaseKillSwitch(
      human,
      c.req.param("orgId"),
      c.req.param("switchId"),
    );
    return c.json(out);
  });

  app.post("/v1/orgs/:orgId/api-keys", async (c) => {
    const human = await requireHuman(c);
    const body = await parseJson(c, CreateApiKeySchema);
    const out = await opts.service.createApiKey(human, c.req.param("orgId"), body);
    return c.json(out, 201);
  });

  app.delete("/v1/orgs/:orgId/api-keys/:keyId", async (c) => {
    const human = await requireHuman(c);
    const out = await opts.service.revokeApiKey(human, c.req.param("orgId"), c.req.param("keyId"));
    return c.json(out);
  });

  app.get("/v1/orgs/:orgId/brief", async (c) => {
    const human = await requireHuman(c);
    const brief = await opts.service.getExecutiveBrief(human, c.req.param("orgId"));
    return c.json(brief);
  });

  app.get("/v1/orgs/:orgId/events", async (c) => {
    const human = await requireHuman(c);
    const orgId = c.req.param("orgId");
    await opts.service.assertHumanMember(human, orgId);
    if (opts.disableSse) {
      // Per WHATWG HTML spec, HTTP 204 tells EventSource not to reconnect (avoids serverless timeout storms).
      const reqOrigin = c.req.header("origin");
      const headers: Record<string, string> = {
        "cache-control": "no-store",
        [ARCHWAY_VERSION_HEADER]: ARCHWAY_API_VERSION,
      };
      if (reqOrigin && trustedOrigins.has(reqOrigin)) {
        headers["access-control-allow-origin"] = reqOrigin;
        headers["access-control-allow-credentials"] = "true";
      }
      return new Response(null, { status: 204, headers });
    }
    let cleanupRef: (() => void) | null = null;
    const stream = new ReadableStream({
      start(controller) {
        const enc = new TextEncoder();
        let closed = false;
        const send = (evt: Record<string, unknown>) => {
          if (closed) return;
          try {
            controller.enqueue(enc.encode(`data: ${JSON.stringify(evt)}\n\n`));
          } catch {
            cleanup();
          }
        };
        const heartbeat = setInterval(() => {
          if (closed) return;
          try {
            controller.enqueue(enc.encode(": keep-alive\n\n"));
          } catch {
            cleanup();
          }
        }, 25_000);
        heartbeat.unref?.();
        const cleanup = () => {
          if (closed) return;
          closed = true;
          clearInterval(heartbeat);
          opts.service.events.off(orgId, send);
          c.req.raw.signal.removeEventListener("abort", cleanup);
          try {
            controller.close();
          } catch {}
        };
        cleanupRef = cleanup;
        send({ type: "connected", orgId });
        opts.service.events.on(orgId, send);
        if (c.req.raw.signal.aborted) {
          cleanup();
        } else {
          c.req.raw.signal.addEventListener("abort", cleanup, { once: true });
        }
      },
      cancel() {
        cleanupRef?.();
      },
    });
    const reqOrigin = c.req.header("origin");
    const sseHeaders: Record<string, string> = {
      "content-type": "text/event-stream",
      "cache-control": "no-store",
      "x-accel-buffering": "no",
      [ARCHWAY_VERSION_HEADER]: ARCHWAY_API_VERSION,
    };
    if (reqOrigin && trustedOrigins.has(reqOrigin)) {
      sseHeaders["access-control-allow-origin"] = reqOrigin;
      sseHeaders["access-control-allow-credentials"] = "true";
    }
    return new Response(stream, { headers: sseHeaders });
  });

  app.post("/v1/webhooks/slack", async (c) => {
    const rawBody = await readTextWithLimit(c.req.raw, MAX_SLACK_BODY_BYTES);
    const out = await handleSlackInteraction({
      service: opts.service,
      signingSecret: opts.slackSigningSecret,
      timestampHeader: c.req.header("x-slack-request-timestamp") ?? null,
      signatureHeader: c.req.header("x-slack-signature") ?? null,
      rawBody,
    });
    return c.json(out.body, out.status as 200 | 400 | 401 | 403);
  });

  return app;
}
