import { createHash, createHmac } from "node:crypto";

/**
 * RFC 8785 (JCS) canonical JSON serialization & domain-separated SHA-256 digesting.
 *
 * One-way door: changing serialization or domain formatting invalidates stored digests.
 * Rejects non-JSON values, lone UTF-16 surrogates, unsafe integers, cycles, and oversize inputs.
 */

export const CANONICAL_MAX_DEPTH = 64;
export const CANONICAL_MAX_VALUES = 100_000;
export const CANONICAL_MAX_BYTES = 16 * 1024 * 1024;

export type CanonicalizationErrorCode =
  | "non_finite_number"
  | "negative_zero"
  | "unsafe_number"
  | "undefined"
  | "function"
  | "symbol"
  | "bigint"
  | "non_plain_object"
  | "lone_surrogate"
  | "cycle"
  | "max_depth"
  | "too_large";

export class CanonicalizationError extends Error {
  readonly code: CanonicalizationErrorCode;
  readonly path: string;
  constructor(code: CanonicalizationErrorCode, path: string, detail: string) {
    super(`${code} at ${JSON.stringify(path)}: ${detail}`);
    this.name = "CanonicalizationError";
    this.code = code;
    this.path = path;
  }
}

export const DIGEST_DOMAINS = Object.freeze({
  actionPayload: "action_ledger.action_payload.v1",
  idempotency: "action_ledger.idempotency.v1",
  receiptBody: "action_ledger.receipt_body.v1",
  receiptEnvelope: "action_ledger.receipt_envelope.v1",
  subjectRef: "action_ledger.subject_ref.v1",
  rationale: "action_ledger.rationale.v1",
  feedbackNote: "action_ledger.feedback_note.v1",
} as const);

export type DigestDomain = (typeof DIGEST_DOMAINS)[keyof typeof DIGEST_DOMAINS];
export const DIGEST_RE = /^[0-9a-f]{64}$/;

const NUL_BYTE = Buffer.from([0x00]);

function formatPath(segments: readonly (string | number)[], extra?: string | number): string {
  let out = "";
  for (let i = 0; i < segments.length; i++) {
    const seg = String(segments[i]);
    out += `/${seg.includes("~") || seg.includes("/") ? seg.replaceAll("~", "~0").replaceAll("/", "~1") : seg}`;
  }
  if (extra !== undefined) {
    const seg = String(extra);
    out += `/${seg.includes("~") || seg.includes("/") ? seg.replaceAll("~", "~0").replaceAll("/", "~1") : seg}`;
  }
  return out;
}

export function loneSurrogateIndex(s: string): number {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = i + 1 < s.length ? s.charCodeAt(i + 1) : -1;
      if (next >= 0xdc00 && next <= 0xdfff) {
        i++;
        continue;
      }
      return i;
    }
    if (c >= 0xdc00 && c <= 0xdfff) return i;
  }
  return -1;
}

export const compareUtf16 = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

interface Budget {
  values: number;
  bytes: number;
}

function spend(
  budget: Budget,
  pathStack: readonly (string | number)[],
  bytes: number,
  extra?: string | number,
): void {
  budget.bytes += bytes;
  if (budget.bytes > CANONICAL_MAX_BYTES) {
    throw new CanonicalizationError(
      "too_large",
      formatPath(pathStack, extra),
      `exceeds ${CANONICAL_MAX_BYTES} bytes`,
    );
  }
}

function checkRemainingValues(
  budget: Budget,
  pathStack: readonly (string | number)[],
  children: number,
): void {
  if (children > CANONICAL_MAX_VALUES - budget.values) {
    throw new CanonicalizationError(
      "too_large",
      formatPath(pathStack),
      `exceeds ${CANONICAL_MAX_VALUES} values`,
    );
  }
}

export function isSimpleAscii(s: string): boolean {
  const len = s.length;
  for (let i = 0; i < len; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x20 || c > 0x7e || c === 0x22 || c === 0x5c) return false;
  }
  return true;
}

export function isWellFormedString(s: string): boolean {
  return (s as unknown as { isWellFormed(): boolean }).isWellFormed();
}

function serializeString(
  s: string,
  budget: Budget,
  pathStack: readonly (string | number)[],
  extra?: string | number,
): string {
  if (isSimpleAscii(s)) {
    spend(budget, pathStack, s.length + 2, extra);
    return `"${s}"`;
  }
  if (!isWellFormedString(s)) {
    const bad = loneSurrogateIndex(s);
    throw new CanonicalizationError(
      "lone_surrogate",
      formatPath(pathStack, extra),
      `unpaired surrogate U+${s.charCodeAt(bad).toString(16).toUpperCase()} at index ${bad}`,
    );
  }
  const encoded = JSON.stringify(s);
  spend(budget, pathStack, Buffer.byteLength(encoded, "utf8"), extra);
  return encoded;
}

function serializeNumber(
  n: number,
  budget: Budget,
  pathStack: readonly (string | number)[],
): string {
  if (!Number.isFinite(n)) {
    throw new CanonicalizationError("non_finite_number", formatPath(pathStack), String(n));
  }
  if (Object.is(n, -0)) {
    throw new CanonicalizationError("negative_zero", formatPath(pathStack), "-0");
  }
  if (Math.abs(n) > Number.MAX_SAFE_INTEGER) {
    throw new CanonicalizationError(
      "unsafe_number",
      formatPath(pathStack),
      `${n} outside safe integer range`,
    );
  }
  const text = String(n);
  spend(budget, pathStack, text.length);
  return text;
}

function checkArrayShape(a: unknown[], pathStack: readonly (string | number)[]): void {
  if (Object.getPrototypeOf(a) !== Array.prototype) {
    throw new CanonicalizationError("non_plain_object", formatPath(pathStack), "array subclass");
  }
  if (Object.getOwnPropertySymbols(a).length > 0) {
    throw new CanonicalizationError("non_plain_object", formatPath(pathStack), "array symbol keys");
  }
  const len = a.length;
  const names = Object.getOwnPropertyNames(a);
  if (names.length !== len + 1) {
    for (let i = 0; i < len; i++) {
      if (!Object.hasOwn(a, i)) {
        throw new CanonicalizationError("undefined", formatPath(pathStack, i), "array hole");
      }
    }
    throw new CanonicalizationError(
      "non_plain_object",
      formatPath(pathStack),
      "extra array properties",
    );
  }
  for (let i = 0; i < len; i++) {
    const d = Object.getOwnPropertyDescriptor(a, i);
    if (!d) throw new CanonicalizationError("undefined", formatPath(pathStack, i), "hole");
    if (d.get !== undefined || d.set !== undefined) {
      throw new CanonicalizationError(
        "non_plain_object",
        formatPath(pathStack, i),
        "accessor element",
      );
    }
  }
}

function plainObjectKeys(
  o: object,
  pathStack: readonly (string | number)[],
  budget: Budget,
): string[] {
  const proto: unknown = Object.getPrototypeOf(o);
  if (proto !== Object.prototype && proto !== null) {
    throw new CanonicalizationError(
      "non_plain_object",
      formatPath(pathStack),
      "not a plain object",
    );
  }
  if (Object.getOwnPropertySymbols(o).length > 0) {
    throw new CanonicalizationError("non_plain_object", formatPath(pathStack), "symbol keys");
  }
  const names = Object.getOwnPropertyNames(o);
  checkRemainingValues(budget, pathStack, names.length);
  for (let i = 0; i < names.length; i++) {
    const k = names[i]!;
    const d = Object.getOwnPropertyDescriptor(o, k);
    if (!d || !d.enumerable || d.get !== undefined || d.set !== undefined) {
      throw new CanonicalizationError(
        "non_plain_object",
        formatPath(pathStack, k),
        "accessor/non-enum",
      );
    }
  }
  return names;
}

function serialize(
  value: unknown,
  pathStack: (string | number)[],
  depth: number,
  ancestors: object[],
  budget: Budget,
): string {
  budget.values += 1;
  if (budget.values > CANONICAL_MAX_VALUES) {
    throw new CanonicalizationError(
      "too_large",
      formatPath(pathStack),
      `exceeds ${CANONICAL_MAX_VALUES} values`,
    );
  }
  switch (typeof value) {
    case "string":
      return serializeString(value, budget, pathStack);
    case "number":
      return serializeNumber(value, budget, pathStack);
    case "boolean":
      spend(budget, pathStack, value ? 4 : 5);
      return value ? "true" : "false";
    case "undefined":
      throw new CanonicalizationError("undefined", formatPath(pathStack), "undefined is not JSON");
    case "function":
      throw new CanonicalizationError("function", formatPath(pathStack), "function is not JSON");
    case "symbol":
      throw new CanonicalizationError("symbol", formatPath(pathStack), "symbol is not JSON");
    case "bigint":
      throw new CanonicalizationError("bigint", formatPath(pathStack), "bigint is not JSON");
    case "object":
      break;
  }
  if (value === null) {
    spend(budget, pathStack, 4);
    return "null";
  }
  const obj = value as object;
  if (ancestors.includes(obj)) {
    throw new CanonicalizationError("cycle", formatPath(pathStack), "cyclic reference");
  }
  const nextDepth = depth + 1;
  if (nextDepth > CANONICAL_MAX_DEPTH) {
    throw new CanonicalizationError(
      "max_depth",
      formatPath(pathStack),
      `depth > ${CANONICAL_MAX_DEPTH}`,
    );
  }
  ancestors.push(obj);
  try {
    if (Array.isArray(obj)) {
      const len = obj.length;
      checkRemainingValues(budget, pathStack, len);
      checkArrayShape(obj, pathStack);
      spend(budget, pathStack, 2 + (len > 1 ? len - 1 : 0));
      let out = "[";
      for (let i = 0; i < len; i++) {
        if (i > 0) out += ",";
        pathStack.push(i);
        try {
          out += serialize(obj[i], pathStack, nextDepth, ancestors, budget);
        } finally {
          pathStack.pop();
        }
      }
      return `${out}]`;
    }
    const keys = plainObjectKeys(obj, pathStack, budget);
    if (keys.length > 1) keys.sort(compareUtf16);
    spend(budget, pathStack, 2 + keys.length + (keys.length > 1 ? keys.length - 1 : 0));
    const rec = obj as Record<string, unknown>;
    let out = "{";
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i]!;
      if (i > 0) out += ",";
      const key = serializeString(k, budget, pathStack, k);
      pathStack.push(k);
      try {
        out += `${key}:${serialize(rec[k], pathStack, nextDepth, ancestors, budget)}`;
      } finally {
        pathStack.pop();
      }
    }
    return `${out}}`;
  } finally {
    ancestors.pop();
  }
}

export function canonicalize(value: unknown): string {
  return serialize(value, [], 0, [], { values: 0, bytes: 0 });
}

/** Lowercase hex SHA-256 of `UTF-8(domain) || 0x00 || UTF-8(canonicalize(value))`. */
export function canonicalDigest(domain: DigestDomain, value: unknown): string {
  const canonical = canonicalize(value);
  return createHash("sha256")
    .update(domain, "utf8")
    .update(NUL_BYTE)
    .update(canonical, "utf8")
    .digest("hex");
}

const MIN_SUBJECT_PEPPER_BYTES = 16;

/** Derives a dedicated domain-separated HMAC pepper for `hashSubjectRef` from a server secret. */
export function deriveSubjectPepper(masterSecret: string): string {
  if (Buffer.byteLength(masterSecret, "utf8") < 32) {
    throw new RangeError("masterSecret must be at least 32 UTF-8 bytes");
  }
  return createHmac("sha256", masterSecret)
    .update("archway.action-ledger.subject-pepper.v1", "utf8")
    .digest("hex");
}

/**
 * Produces a keyed, org-scoped opaque subject reference (`subj_<32 hex>`) via HMAC-SHA256
 * so customer emails, ticket IDs, or phone numbers cannot be reversed via offline dictionary
 * hashing against exported receipt bundles.
 */
export function hashSubjectRef(orgId: string, rawSubject: string, pepper: string): string {
  if (Buffer.byteLength(pepper, "utf8") < MIN_SUBJECT_PEPPER_BYTES) {
    throw new RangeError(`subject pepper must be at least ${MIN_SUBJECT_PEPPER_BYTES} UTF-8 bytes`);
  }
  const canonical = canonicalize({ orgId, subject: rawSubject });
  const digest = createHmac("sha256", pepper)
    .update(DIGEST_DOMAINS.subjectRef, "utf8")
    .update(NUL_BYTE)
    .update(canonical, "utf8")
    .digest("hex");
  return `subj_${digest.slice(0, 32)}`;
}
