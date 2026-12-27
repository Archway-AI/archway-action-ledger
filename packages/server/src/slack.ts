import { createHmac, timingSafeEqual } from "node:crypto";
import {
  DECLINE_REASON_CODES,
  DIGEST_RE,
  type DeclineReasonCode,
} from "@archwayai/action-ledger-core";
import { z } from "zod";
import type { ActionLedgerService, ActionView, SlackNotifier } from "./service.ts";

/**
 * Slack Model D — Verdict-Courier Approval Surface.
 *
 * Slack is strictly a COURIER for human verdicts, NEVER the authority:
 * 1. Raw-body HMAC-SHA256 verification (`v0=HMAC-SHA256(secret, "v0:"+ts+":"+rawBody)`), fail-closed if unset.
 * 2. Strict 300-second replay window.
 * 3. Server-side allowlist mapping Slack `user.id` -> `al_members.slack_user_id` (channel membership != auth).
 * 4. Buttons carry only `{ orgId, actionId, payloadSha256 }` (never the action body).
 * 5. Lifecycle-synced `chat.update` freezes cards once resolved (zero stale clickable buttons).
 */

const REPLAY_WINDOW_SECONDS = 300;

const SlackButtonRefSchema = z.object({
  orgId: z.string().min(1).max(128),
  actionId: z.string().min(1).max(128),
  payloadSha256: z.string().regex(DIGEST_RE),
  declineReason: z.string().max(64).optional(),
});

/** Escapes agent- or user-controlled text so untrusted strings cannot inject Slack mrkdwn links/mentions. */
function escapeSlackText(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("`", "'")
    .replaceAll(/[\r\n]/g, " ")
    .slice(0, 300);
}

function slackCode(value: string) {
  return "`" + escapeSlackText(value) + "`";
}

export function escapeSlackMrkdwn(raw: string): string {
  return escapeSlackText(raw)
    .replaceAll("*", "\\*")
    .replaceAll("_", "\\_")
    .replaceAll("~", "\\~")
    .slice(0, 300);
}

export function verifySlackSignature(params: {
  signingSecret: string | undefined;
  timestampHeader: string | null;
  signatureHeader: string | null;
  rawBody: string;
  nowSeconds?: number;
}): { ok: true } | { ok: false; reason: string } {
  if (!params.signingSecret || params.signingSecret.length < 16) {
    return { ok: false, reason: "slack_signing_secret_not_configured" };
  }
  if (!params.timestampHeader || !params.signatureHeader) {
    return { ok: false, reason: "missing_slack_signature_headers" };
  }
  if (!/^\d+$/.test(params.timestampHeader)) {
    return { ok: false, reason: "invalid_slack_timestamp" };
  }
  const ts = Number.parseInt(params.timestampHeader, 10);
  if (!Number.isSafeInteger(ts)) {
    return { ok: false, reason: "invalid_slack_timestamp" };
  }
  const nowSec = params.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (Math.abs(nowSec - ts) > REPLAY_WINDOW_SECONDS) {
    return { ok: false, reason: "slack_timestamp_out_of_window" };
  }
  const baseString = `v0:${ts}:${params.rawBody}`;
  const expected = `v0=${createHmac("sha256", params.signingSecret).update(baseString, "utf8").digest("hex")}`;
  const a = Buffer.from(params.signatureHeader, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return { ok: false, reason: "invalid_slack_signature" };
  }
  return { ok: true };
}

const currencies = new Set(Intl.supportedValuesOf("currency"));

function actionName(key: string) {
  return key
    .replace(/[\r\n._-]+/g, " ")
    .trim()
    .replace(/^./, (letter) => letter.toUpperCase());
}

export function buildApprovalBlocks(action: ActionView) {
  const payloadRef = JSON.stringify({
    orgId: action.orgId,
    actionId: action.id,
    payloadSha256: action.payloadSha256,
  });
  let amountLine = "";
  if (action.amountCents !== null) {
    const digits =
      action.currency && currencies.has(action.currency)
        ? new Intl.NumberFormat("en-US", {
            style: "currency",
            currency: action.currency,
          }).resolvedOptions().maximumFractionDigits
        : undefined;
    amountLine =
      digits === undefined
        ? ` · ${action.amountCents}${action.currency ? " " + action.currency.replace(/[\r\n]/g, " ").slice(0, 32) : ""} in the smallest unit${action.currency ? "" : ", currency not set"}`
        : action.currency === "USD"
          ? " · " +
            new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(
              action.amountCents / 100,
            )
          : ` · ${(action.amountCents / 10 ** digits).toFixed(digits)} ${action.currency}`;
  }

  const title = "Approval needed · " + actionName(action.action);
  const safeSummary = escapeSlackMrkdwn(action.summary ?? action.action);
  const safeTarget = escapeSlackMrkdwn(action.target);
  const safeAgent = escapeSlackMrkdwn(action.agentName ?? action.agentId);

  return [
    {
      type: "header",
      text: { type: "plain_text", text: title.slice(0, 150) },
    },
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: `${safeSummary}${escapeSlackMrkdwn(amountLine)}\n${slackCode(action.action)} · ${safeTarget} · ${action.risk} risk\nAsked by ${safeAgent}\n<${action.approvalUrl}|View details →>`,
      },
    },
    {
      type: "actions",
      elements: [
        {
          type: "button",
          action_id: "archway_approve",
          style: "primary",
          text: { type: "plain_text", text: "Approve" },
          value: payloadRef,
        },
        {
          type: "button",
          action_id: "archway_decline",
          text: { type: "plain_text", text: "Decline" },
          value: payloadRef,
        },
      ],
    },
  ];
}

const declineLabels: Record<DeclineReasonCode, string> = {
  missing_business_rule: "A rule is missing",
  wrong_judgment: "Wrong choice",
  wrong_tone_or_creative: "Wrong tone",
  bad_or_stale_data: "Out of date data",
  timing_only: "Not now",
};

export function buildFrozenBlocks(params: {
  action: ActionView;
  verdict: "approve" | "decline";
  approverLabel: string;
  declineReason?: string | null;
}) {
  const verb = params.verdict === "approve" ? "Approved" : "Declined";
  const reason = DECLINE_REASON_CODES.find((code) => code === params.declineReason);
  const reasonLine = params.declineReason
    ? `\nReason: \`${escapeSlackMrkdwn(reason ? declineLabels[reason] : params.declineReason)}\``
    : "";
  return [
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: `*${verb}* · ${slackCode(params.action.action)} on ${slackCode(params.action.target)}${reasonLine}\nDecided by *${escapeSlackMrkdwn(params.approverLabel)}*\n<${params.action.approvalUrl}|Inspect receipt →>`,
      },
    },
  ];
}

export function createSlackNotifier(
  botToken: string,
  fetchImpl: typeof fetch = fetch,
): SlackNotifier {
  async function slackApi(method: string, body: Record<string, unknown>) {
    const res = await fetchImpl(`https://slack.com/api/${method}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${botToken}`,
        "content-type": "application/json; charset=utf-8",
      },
      body: JSON.stringify(body),
    });
    return (await res.json()) as { ok: boolean; channel?: string; ts?: string };
  }

  return {
    async postApprovalCard({ channelId, action }) {
      const out = await slackApi("chat.postMessage", {
        channel: channelId,
        text: `Approval needed: ${action.action} (${action.target})`,
        blocks: buildApprovalBlocks(action),
      });
      if (!out.ok || !out.channel || !out.ts) return null;
      return { channel: out.channel, ts: out.ts };
    },
    async updateDecisionCard({ channel, ts, action, verdict, approverLabel, declineReason }) {
      await slackApi("chat.update", {
        channel,
        ts,
        text: `${verdict === "approve" ? "Approved" : "Declined"}: ${action.action}`,
        blocks: buildFrozenBlocks({
          action,
          verdict,
          approverLabel,
          declineReason: declineReason ?? null,
        }),
      });
    },
  };
}

interface SlackInteractivePayload {
  type?: string;
  team?: { id?: string };
  channel?: { id?: string };
  message?: { ts?: string };
  user?: { id?: string };
  actions?: Array<{ action_id?: string; value?: string }>;
}

/** Handles Slack interactive button payloads after raw-body HMAC verification. */
export async function handleSlackInteraction(params: {
  service: ActionLedgerService;
  signingSecret: string | undefined;
  timestampHeader: string | null;
  signatureHeader: string | null;
  rawBody: string;
  nowSeconds?: number;
}): Promise<{ status: number; body: Record<string, unknown> }> {
  const sig = verifySlackSignature({
    signingSecret: params.signingSecret,
    timestampHeader: params.timestampHeader,
    signatureHeader: params.signatureHeader,
    rawBody: params.rawBody,
    ...(params.nowSeconds !== undefined ? { nowSeconds: params.nowSeconds } : {}),
  });
  if (!sig.ok) {
    return { status: 401, body: { code: sig.reason, message: "Slack signature check failed." } };
  }

  const form = new URLSearchParams(params.rawBody);
  const rawPayload = form.get("payload");
  if (!rawPayload) {
    return {
      status: 400,
      body: { code: "missing_payload", message: "Missing Slack payload field." },
    };
  }

  let payload: SlackInteractivePayload;
  try {
    payload = JSON.parse(rawPayload) as SlackInteractivePayload;
  } catch {
    return {
      status: 400,
      body: { code: "invalid_payload", message: "Invalid Slack JSON payload." },
    };
  }

  if (payload?.type !== "block_actions") {
    return {
      status: 400,
      body: { code: "unsupported_interaction_type", message: "Expected block_actions payload." },
    };
  }

  const slackUserId = payload.user?.id;
  const act = payload.actions?.[0];
  if (!slackUserId || !act?.action_id || !act.value) {
    return {
      status: 400,
      body: { code: "invalid_interaction", message: "Missing user or action." },
    };
  }
  if (act.action_id !== "archway_approve" && act.action_id !== "archway_decline") {
    return {
      status: 400,
      body: { code: "unknown_action_id", message: "Unsupported Slack button." },
    };
  }

  let parsedRawRef: unknown;
  try {
    parsedRawRef = JSON.parse(act.value);
  } catch {
    return {
      status: 400,
      body: { code: "invalid_button_value", message: "Malformed button value." },
    };
  }
  const refParsed = SlackButtonRefSchema.safeParse(parsedRawRef);
  if (!refParsed.success) {
    return {
      status: 400,
      body: { code: "incomplete_button_value", message: "Invalid or incomplete action ref." },
    };
  }
  const ref = refParsed.data;

  const approver = await params.service.resolveSlackApprover(
    ref.orgId,
    slackUserId,
    payload.team?.id,
  );
  if (!approver) {
    return {
      status: 403,
      body: {
        code: "slack_user_not_authorized",
        message: "Your Slack user is not linked to an eligible approver in this organization.",
      },
    };
  }

  const verdict = act.action_id === "archway_approve" ? "approve" : "decline";
  const declineReason: DeclineReasonCode | undefined =
    ref.declineReason && (DECLINE_REASON_CODES as readonly string[]).includes(ref.declineReason)
      ? (ref.declineReason as DeclineReasonCode)
      : verdict === "decline"
        ? "wrong_judgment"
        : undefined;

  const decided = await params.service.decideAction(
    approver,
    ref.orgId,
    ref.actionId,
    {
      verdict,
      payloadSha256: ref.payloadSha256,
      ...(declineReason ? { declineReason } : {}),
    },
    {
      channel: "slack",
      ...(payload.channel?.id ? { expectedSlackChannel: payload.channel.id } : {}),
      ...(payload.message?.ts ? { expectedSlackTs: payload.message.ts } : {}),
    },
  );

  return {
    status: 200,
    body: {
      ok: true,
      actionId: decided.action.id,
      status: decided.action.status,
      receiptId: decided.receipt.id,
      receiptSeq: decided.receipt.seq,
    },
  };
}
