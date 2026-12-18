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

const pointer = (path: string, key: string | number) =>
  `${path}/${String(key).replaceAll("~", "~0").replaceAll("/", "~1")}`;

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

const utf8 = new TextEncoder();

function spend(budget: Budget, path: string, bytes: number): void {
  budget.bytes += bytes;
  if (budget.bytes > CANONICAL_MAX_BYTES) {
    throw new CanonicalizationError("too_large", path, `exceeds ${CANONICAL_MAX_BYTES} bytes`);
  }
}

function checkRemainingValues(budget: Budget, path: string, children: number): void {
  if (children > CANONICAL_MAX_VALUES - budget.values) {
    throw new CanonicalizationError("too_large", path, `exceeds ${CANONICAL_MAX_VALUES} values`);
  }
}

function token(budget: Budget, path: string, text: string): string {
  spend(budget, path, utf8.encode(text).byteLength);
  return text;
}

function serializeString(s: string, path: string): string {
  const bad = loneSurrogateIndex(s);
  if (bad !== -1) {
    throw new CanonicalizationError(
      "lone_surrogate",
      path,
      `unpaired surrogate U+${s.charCodeAt(bad).toString(16).toUpperCase()} at index ${bad}`,
    );
  }
  return JSON.stringify(s);
}

function serializeNumber(n: number, path: string): string {
  if (!Number.isFinite(n)) throw new CanonicalizationError("non_finite_number", path, String(n));
  if (Object.is(n, -0)) throw new CanonicalizationError("negative_zero", path, "-0");
  if (Math.abs(n) > Number.MAX_SAFE_INTEGER) {
    throw new CanonicalizationError("unsafe_number", path, `${n} outside safe integer range`);
  }
  return String(n);
}

function checkArrayShape(a: unknown[], path: string): void {
  if (Object.getPrototypeOf(a) !== Array.prototype) {
    throw new CanonicalizationError("non_plain_object", path, "array subclass");
  }
  if (Object.getOwnPropertySymbols(a).length > 0) {
    throw new CanonicalizationError("non_plain_object", path, "array symbol keys");
  }
  const names = Object.getOwnPropertyNames(a);
  if (names.length !== a.length + 1) {
    for (let i = 0; i < a.length; i++) {
      if (!Object.hasOwn(a, i)) {
        throw new CanonicalizationError("undefined", pointer(path, i), "array hole");
      }
    }
    throw new CanonicalizationError("non_plain_object", path, "extra array properties");
  }
  for (let i = 0; i < a.length; i++) {
    const d = Object.getOwnPropertyDescriptor(a, i);
    if (!d) throw new CanonicalizationError("undefined", pointer(path, i), "hole");
    if (d.get !== undefined || d.set !== undefined) {
      throw new CanonicalizationError("non_plain_object", pointer(path, i), "accessor element");
    }
  }
}

function plainObjectKeys(o: object, path: string, budget: Budget): string[] {
  const proto: unknown = Object.getPrototypeOf(o);
  if (proto !== Object.prototype && proto !== null) {
    throw new CanonicalizationError("non_plain_object", path, "not a plain object");
  }
  if (Object.getOwnPropertySymbols(o).length > 0) {
    throw new CanonicalizationError("non_plain_object", path, "symbol keys");
  }
  const names = Object.getOwnPropertyNames(o);
  checkRemainingValues(budget, path, names.length);
  for (const k of names) {
    const d = Object.getOwnPropertyDescriptor(o, k);
    if (!d || !d.enumerable || d.get !== undefined || d.set !== undefined) {
      throw new CanonicalizationError("non_plain_object", pointer(path, k), "accessor/non-enum");
    }
  }
  return names;
}

function serialize(
  value: unknown,
  path: string,
  depth: number,
  ancestors: object[],
  budget: Budget,
): string {
  budget.values += 1;
  if (budget.values > CANONICAL_MAX_VALUES) {
    throw new CanonicalizationError("too_large", path, `exceeds ${CANONICAL_MAX_VALUES} values`);
  }
  switch (typeof value) {
    case "string":
      return token(budget, path, serializeString(value, path));
    case "number":
      return token(budget, path, serializeNumber(value, path));
    case "boolean":
      return token(budget, path, value ? "true" : "false");
    case "undefined":
      throw new CanonicalizationError("undefined", path, "undefined is not JSON");
    case "function":
      throw new CanonicalizationError("function", path, "function is not JSON");
    case "symbol":
      throw new CanonicalizationError("symbol", path, "symbol is not JSON");
    case "bigint":
      throw new CanonicalizationError("bigint", path, "bigint is not JSON");
    case "object":
      break;
  }
  if (value === null) return token(budget, path, "null");
  const obj = value as object;
  if (ancestors.includes(obj)) throw new CanonicalizationError("cycle", path, "cyclic reference");
  const nextDepth = depth + 1;
  if (nextDepth > CANONICAL_MAX_DEPTH) {
    throw new CanonicalizationError("max_depth", path, `depth > ${CANONICAL_MAX_DEPTH}`);
  }
  ancestors.push(obj);
  try {
    if (Array.isArray(obj)) {
      checkRemainingValues(budget, path, obj.length);
      checkArrayShape(obj, path);
      spend(budget, path, 2 + Math.max(0, obj.length - 1));
      const parts: string[] = [];
      for (let i = 0; i < obj.length; i++) {
        parts.push(serialize(obj[i], pointer(path, i), nextDepth, ancestors, budget));
      }
      return `[${parts.join(",")}]`;
    }
    const keys = plainObjectKeys(obj, path, budget).toSorted(compareUtf16);
    spend(budget, path, 2 + keys.length + Math.max(0, keys.length - 1));
    const parts: string[] = [];
    for (const k of keys) {
      const p = pointer(path, k);
      const key = token(budget, p, serializeString(k, p));
      parts.push(
        `${key}:${serialize((obj as Record<string, unknown>)[k], p, nextDepth, ancestors, budget)}`,
      );
    }
    return `{${parts.join(",")}}`;
  } finally {
    ancestors.pop();
  }
}

export function canonicalize(value: unknown): string {
  return serialize(value, "", 0, [], { values: 0, bytes: 0 });
}

/** Lowercase hex SHA-256 of `UTF-8(domain) || 0x00 || UTF-8(canonicalize(value))`. */
export function canonicalDigest(domain: DigestDomain, value: unknown): string {
  const canonical = canonicalize(value);
  return createHash("sha256")
    .update(Buffer.from(domain, "utf8"))
    .update(Buffer.from([0x00]))
    .update(Buffer.from(canonical, "utf8"))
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
    .update(Buffer.from(DIGEST_DOMAINS.subjectRef, "utf8"))
    .update(Buffer.from([0x00]))
    .update(Buffer.from(canonical, "utf8"))
    .digest("hex");
  return `subj_${digest.slice(0, 32)}`;
}
