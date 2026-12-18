import { randomBytes } from "node:crypto";

/**
 * UUIDv7 generator and TypeID-compatible prefixed public ID codec (`act_`, `org_`, `war_`, ...).
 * Preserves lexicographical time order across both canonical UUIDv7 and Crockford Base32 forms.
 */

export const ARCHWAY_API_VERSION = "2026-12-12" as const;
export const ARCHWAY_VERSION_HEADER = "x-archway-version" as const;

export const UUID7_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export const ID_PREFIXES = Object.freeze({
  org: "org",
  action: "act",
  warrant: "war",
  receipt: "rcpt",
  policy: "pol",
  killSwitch: "sw",
  apiKey: "key",
  decision: "dec",
  feedback: "fb",
} as const);

export type IdKind = keyof typeof ID_PREFIXES;

const ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";
const SUFFIX_RE = /^[0-7][0-9a-hjkmnp-tv-z]{25}$/u;

const DECODE = new Int8Array(128).fill(-1);
for (let i = 0; i < ALPHABET.length; i++) DECODE[ALPHABET.charCodeAt(i)] = i;

const HEX: readonly string[] = Array.from({ length: 256 }, (_, i) =>
  i.toString(16).padStart(2, "0"),
);

let lastMs = 0;
let lastSeq = 0;

/** Monotonic RFC 9562 UUIDv7 generator. */
export function uuidv7(nowMs: number = Date.now()): string {
  const ms = Math.floor(nowMs);
  const rand = randomBytes(10);
  let seq: number;
  if (ms > lastMs) {
    lastMs = ms;
    seq = ((rand[0]! & 0x0f) << 8) | rand[1]!;
    lastSeq = seq;
  } else {
    lastSeq = (lastSeq + 1) & 0x0fff;
    if (lastSeq === 0) lastMs += 1;
    seq = lastSeq;
  }
  const b = new Uint8Array(16);
  const ts = BigInt(lastMs);
  b[0] = Number((ts >> 40n) & 0xffn);
  b[1] = Number((ts >> 32n) & 0xffn);
  b[2] = Number((ts >> 24n) & 0xffn);
  b[3] = Number((ts >> 16n) & 0xffn);
  b[4] = Number((ts >> 8n) & 0xffn);
  b[5] = Number(ts & 0xffn);
  b[6] = 0x70 | ((seq >>> 8) & 0x0f);
  b[7] = seq & 0xff;
  b[8] = 0x80 | (rand[2]! & 0x3f);
  for (let i = 9; i < 16; i++) b[i] = rand[i - 6]!;
  return bytesToUuid(b);
}

function uuidToBytes(uuid: string): Uint8Array {
  const hex = uuid.replaceAll("-", "");
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 16; i++) bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

function bytesToUuid(b: Uint8Array): string {
  const seg = (start: number, end: number): string => {
    let s = "";
    for (let i = start; i < end; i++) s += HEX[b[i]!]!;
    return s;
  };
  return `${seg(0, 4)}-${seg(4, 6)}-${seg(6, 8)}-${seg(8, 10)}-${seg(10, 16)}`;
}

function encodeBytes(b: Uint8Array): string {
  let out = ALPHABET[(b[0]! >>> 5) & 0x07]! + ALPHABET[b[0]! & 0x1f]!;
  for (let bi = 1; bi < 16; bi += 5) {
    const x0 = b[bi]!;
    const x1 = b[bi + 1]!;
    const x2 = b[bi + 2]!;
    const x3 = b[bi + 3]!;
    const x4 = b[bi + 4]!;
    out +=
      ALPHABET[x0 >>> 3]! +
      ALPHABET[((x0 & 0x07) << 2) | (x1 >>> 6)]! +
      ALPHABET[(x1 >>> 1) & 0x1f]! +
      ALPHABET[((x1 & 0x01) << 4) | (x2 >>> 4)]! +
      ALPHABET[((x2 & 0x0f) << 1) | (x3 >>> 7)]! +
      ALPHABET[(x3 >>> 2) & 0x1f]! +
      ALPHABET[((x3 & 0x03) << 3) | (x4 >>> 5)]! +
      ALPHABET[x4 & 0x1f]!;
  }
  return out;
}

function decodeSuffix(suffix: string): Uint8Array {
  const d = (i: number): number => DECODE[suffix.charCodeAt(i)]!;
  const b = new Uint8Array(16);
  b[0] = (d(0) << 5) | d(1);
  for (let bi = 1, si = 2; bi < 16; bi += 5, si += 8) {
    const d0 = d(si);
    const d1 = d(si + 1);
    const d2 = d(si + 2);
    const d3 = d(si + 3);
    const d4 = d(si + 4);
    const d5 = d(si + 5);
    const d6 = d(si + 6);
    const d7 = d(si + 7);
    b[bi] = (d0 << 3) | (d1 >>> 2);
    b[bi + 1] = ((d1 & 0x03) << 6) | (d2 << 1) | (d3 >>> 4);
    b[bi + 2] = ((d3 & 0x0f) << 4) | (d4 >>> 1);
    b[bi + 3] = ((d4 & 0x01) << 7) | (d5 << 2) | (d6 >>> 3);
    b[bi + 4] = ((d6 & 0x07) << 5) | d7;
  }
  return b;
}

export function formatId(kind: IdKind, uuid: string): string {
  if (!UUID7_RE.test(uuid)) throw new RangeError(`invalid UUIDv7: ${uuid}`);
  return `${ID_PREFIXES[kind]}_${encodeBytes(uuidToBytes(uuid))}`;
}

export function newId(kind: IdKind, nowMs?: number): string {
  return formatId(kind, uuidv7(nowMs));
}

export function parseIdToUuid(kind: IdKind, value: string): string | null {
  if (typeof value !== "string") return null;
  if (UUID7_RE.test(value)) return value;
  const prefix = `${ID_PREFIXES[kind]}_`;
  if (!value.startsWith(prefix)) return null;
  const suffix = value.slice(prefix.length);
  if (!SUFFIX_RE.test(suffix)) return null;
  const uuid = bytesToUuid(decodeSuffix(suffix));
  return UUID7_RE.test(uuid) ? uuid : null;
}

export function isTypedId(kind: IdKind, value: string): boolean {
  const prefix = `${ID_PREFIXES[kind]}_`;
  return value.startsWith(prefix) && parseIdToUuid(kind, value) !== null;
}
