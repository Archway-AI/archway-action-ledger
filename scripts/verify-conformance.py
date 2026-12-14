#!/usr/bin/env python3
"""
Zero-dependency Python 3 reference verifier for conformance/v1/vectors.json.

Proves cross-language byte-identical parity for RFC 8785 (JCS) canonical JSON,
domain-separated SHA-256 digests, keyed subject references, war_v1 HMAC-SHA256
execution warrants, and offline hash-chained receipt verification.
"""

from __future__ import annotations

import base64
from datetime import datetime, timezone
import hashlib
import hmac
import json
import math
from pathlib import Path
import sys
from typing import Any


def utf16_key(s: str) -> list[int]:
    encoded = s.encode("utf-16-be")
    return [int.from_bytes(encoded[i : i + 2], "big") for i in range(0, len(encoded), 2)]


def canonicalize(value: Any) -> str:
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, int):
        if abs(value) > 9007199254740991:
            raise ValueError(f"Unsafe integer outside JS safe range: {value}")
        return str(value)
    if isinstance(value, float):
        if not math.isfinite(value):
            raise ValueError(f"Non-finite number: {value}")
        if math.copysign(1.0, value) < 0 and value == 0.0:
            raise ValueError("Negative zero is forbidden")
        if abs(value) > 9007199254740991:
            raise ValueError(f"Unsafe float outside JS safe range: {value}")
        if value.is_integer():
            return str(int(value))
        return json.dumps(value)
    if isinstance(value, str):
        return json.dumps(value, ensure_ascii=False)
    if isinstance(value, list):
        return "[" + ",".join(canonicalize(item) for item in value) + "]"
    if isinstance(value, dict):
        keys = sorted(value.keys(), key=utf16_key)
        return "{" + ",".join(f"{canonicalize(k)}:{canonicalize(value[k])}" for k in keys) + "}"
    raise TypeError(f"Unsupported JSON value: {type(value)!r}")


def canonical_digest(domain: str, value: Any) -> str:
    c = canonicalize(value)
    return hashlib.sha256(domain.encode("utf-8") + b"\x00" + c.encode("utf-8")).hexdigest()


def parse_iso_ms(ts: str) -> int:
    dt = datetime.fromisoformat(ts.replace("Z", "+00:00"))
    return int(dt.astimezone(timezone.utc).timestamp() * 1000)


def b64url_encode(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def b64url_decode(raw: str) -> bytes:
    pad = "=" * ((4 - len(raw) % 4) % 4)
    return base64.urlsafe_b64decode(raw + pad)


def sign_warrant(claims: dict[str, Any], secret: str) -> str:
    enc = b64url_encode(canonicalize(claims).encode("utf-8"))
    sig = b64url_encode(
        hmac.new(secret.encode("utf-8"), f"war_v1.{enc}".encode("utf-8"), hashlib.sha256).digest()
    )
    return f"war_v1.{enc}.{sig}"


def verify_warrant(
    token: str, secret: str, opts: dict[str, Any]
) -> tuple[bool, dict[str, Any] | None, str | None]:
    parts = token.split(".")
    if len(parts) != 3 or parts[0] != "war_v1" or not parts[1] or not parts[2]:
        return False, None, "malformed_warrant"
    _, enc, provided_sig = parts
    expected_digest = hmac.new(
        secret.encode("utf-8"), f"war_v1.{enc}".encode("utf-8"), hashlib.sha256
    ).digest()
    expected_sig = b64url_encode(expected_digest)
    if not hmac.compare_digest(provided_sig.encode("utf-8"), expected_sig.encode("utf-8")):
        return False, None, "invalid_signature"
    if not hmac.compare_digest(b64url_decode(provided_sig), expected_digest):
        return False, None, "invalid_signature"
    claims = json.loads(b64url_decode(enc).decode("utf-8"))
    if parse_iso_ms(opts["now"]) >= parse_iso_ms(claims["expiresAt"]):
        return False, None, "warrant_expired"
    if "expectedOrgId" in opts and claims["orgId"] != opts["expectedOrgId"]:
        return False, None, "org_mismatch"
    if "expectedAgentId" in opts and claims["agentId"] != opts["expectedAgentId"]:
        return False, None, "agent_id_mismatch"
    if "expectedPayloadSha256" in opts and claims["payloadSha256"] != opts["expectedPayloadSha256"]:
        return False, None, "payload_digest_mismatch"
    return True, claims, None


def verify_chain(
    receipts: list[dict[str, Any]], genesis_prev: str
) -> tuple[bool, str | None, int, str, list[str]]:
    errors: list[str] = []
    expected_prev = genesis_prev
    expected_org = receipts[0]["orgId"] if receipts else None
    head_seq = 0
    for idx, r in enumerate(receipts):
        expected_seq = idx + 1
        if r["orgId"] != expected_org:
            errors.append(f"org_mismatch:{r['orgId']}!={expected_org}")
        if r["seq"] != expected_seq:
            errors.append(f"seq_gap:expected_{expected_seq}")
        if r["prevHash"] != expected_prev:
            errors.append("prev_hash_mismatch")
        recomputed_body = canonical_digest("action_ledger.receipt_body.v1", r["body"])
        if recomputed_body != r["bodyDigest"]:
            errors.append("body_digest_mismatch")
        envelope = {
            "id": r["id"],
            "orgId": r["orgId"],
            "seq": r["seq"],
            "verb": r["verb"],
            "actionId": r["actionId"],
            "actorType": r["actorType"],
            "actorId": r["actorId"],
            "payloadSha256": r["payloadSha256"],
            "subjectRef": r["subjectRef"],
            "bodyDigest": r["bodyDigest"],
            "createdAt": r["createdAt"],
            "prevHash": r["prevHash"],
        }
        recomputed_hash = canonical_digest("action_ledger.receipt_envelope.v1", envelope)
        if recomputed_hash != r["hash"]:
            errors.append("envelope_hash_mismatch")
        expected_prev = r["hash"]
        head_seq = r["seq"]
    return len(errors) == 0, expected_org, head_seq, expected_prev, errors


def main() -> int:
    root = Path(__file__).resolve().parent.parent
    vectors_path = root / "conformance" / "v1" / "vectors.json"
    data = json.loads(vectors_path.read_text(encoding="utf-8"))

    # 1. Canonical digests
    for case in data["canonicalDigests"]:
        got_c = canonicalize(case["input"])
        assert got_c == case["expectedCanonical"], f"{case['name']} canonical mismatch: {got_c}"
        got_h = canonical_digest(case["domain"], case["input"])
        assert got_h == case["expectedSha256"], f"{case['name']} sha256 mismatch: {got_h}"

    # 2. Subject references
    sr = data["subjectRefs"]
    pepper = hmac.new(
        sr["masterSecret"].encode("utf-8"),
        b"archway.action-ledger.subject-pepper.v1",
        hashlib.sha256,
    ).hexdigest()
    assert pepper == sr["expectedPepper"], "subject pepper mismatch"
    for case in sr["cases"]:
        c = canonicalize({"orgId": case["orgId"], "subject": case["rawSubject"]})
        h = hmac.new(
            pepper.encode("utf-8"),
            b"action_ledger.subject_ref.v1\x00" + c.encode("utf-8"),
            hashlib.sha256,
        ).hexdigest()
        got_subj = f"subj_{h[:32]}"
        assert got_subj == case["expectedSubjectRef"], f"subjectRef mismatch: {got_subj}"

    # 3. Warrants (including raw 32-byte difference on tampered_signature and decoded claims check)
    w = data["warrants"]
    valid_claims = w["valid"]["claims"]
    got_tok = sign_warrant(valid_claims, w["secret"])
    assert got_tok == w["valid"]["expectedToken"], "warrant token mismatch"
    ok, decoded_claims, reason = verify_warrant(
        got_tok,
        w["secret"],
        {
            "now": w["valid"]["verifyNow"],
            "expectedOrgId": valid_claims["orgId"],
            "expectedAgentId": valid_claims["agentId"],
            "expectedPayloadSha256": valid_claims["payloadSha256"],
        },
    )
    assert ok and reason is None and decoded_claims == valid_claims, (
        f"valid warrant rejected or claims mismatch: reason={reason}"
    )
    valid_raw_sig = b64url_decode(got_tok.rsplit(".", 1)[1])
    for bad in w["invalidCases"]:
        if bad["name"] == "tampered_signature":
            bad_raw_sig = b64url_decode(bad["token"].rsplit(".", 1)[1])
            assert bad_raw_sig != valid_raw_sig, "tampered_signature must mutate actual HMAC bytes"
        ok, _, reason = verify_warrant(bad["token"], w["secret"], bad)
        assert not ok and reason == bad["expectedReason"], (
            f"warrant {bad['name']}: expected {bad['expectedReason']}, got ok={ok} reason={reason}"
        )

    # 4. Receipt chains
    genesis = data["genesisPrevHash"]
    valid_chain = data["receiptChains"]["valid"]
    ok, org_id, head_seq, head_hash, errs = verify_chain(valid_chain["receipts"], genesis)
    assert ok and not errs, f"valid receipt chain failed: {errs}"
    assert org_id == valid_chain["orgId"], f"orgId mismatch: {org_id}"
    assert head_seq == valid_chain["expectedHeadSeq"], f"headSeq mismatch: {head_seq}"
    assert head_hash == valid_chain["expectedHeadHash"], f"headHash mismatch: {head_hash}"
    for bad in data["receiptChains"]["invalidCases"]:
        ok, _, _, _, errs = verify_chain(bad["receipts"], genesis)
        assert not ok and bad["expectedReason"] in errs, (
            f"chain {bad['name']}: expected {bad['expectedReason']} in {errs}"
        )

    total = (
        len(data["canonicalDigests"])
        + len(sr["cases"])
        + 1
        + len(w["invalidCases"])
        + 1
        + len(data["receiptChains"]["invalidCases"])
    )
    print(f"[conformance-py] OK ({total} vectors verified against {vectors_path.name})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
