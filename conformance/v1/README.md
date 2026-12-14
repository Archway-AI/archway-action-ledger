# Cross-Language Conformance Vectors (`v1`)

`vectors.json` defines language-agnostic test vectors for Archway Action Ledger's cryptographic primitives so TypeScript (`@archwayai/action-ledger-core`), Python (`scripts/verify-conformance.py`), and any future Rust verifier CLI prove byte-identical behavior in CI:

1. **Canonical JCS JSON + Domain-Separated SHA-256 (`canonicalDigests`)** — RFC 8785 UTF-16 code-unit key sorting (including supplementary-plane vs BMP code points), Unicode string serialization, and `UTF-8(domain) || 0x00 || UTF-8(canonical)` domain separation.
2. **Keyed Subject References (`subjectRefs`)** — `deriveSubjectPepper` and org-scoped `subj_<32 hex>` HMAC-SHA256 digests.
3. **Single-Use Execution Warrants (`warrants`)** — `war_v1.<base64url-jcs-json>.<base64url-hmac-sha256>` token construction and negative checks (signature tampering, expiration, org/agent/payload-digest mismatch).
4. **Offline Receipt Chain Verification (`receiptChains`)** — 3-entry `GENESIS_PREV_HASH` hash-linked chain plus negative tamper cases (modified body, broken `prevHash`, sequence gap, cross-org splice).

## Verification

- TypeScript: `pnpm test` (`packages/core/src/core.test.ts`)
- Python reference verifier (zero third-party deps): `python3 scripts/verify-conformance.py`
- Any future Rust crate implementing these vectors MUST pass all cases in `vectors.json` and enforce `cargo-deny` in CI.
