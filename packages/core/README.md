# @archwayai/action-ledger-core

Pure TypeScript cryptographic & policy core for **Archway Action Ledger** (Apache-2.0).

## Features

- **RFC 8785 (JCS) canonical JSON** + domain-separated SHA-256 (`canonicalize`, `canonicalDigest`)
- **Keyed PII-free subject references** (`hashSubjectRef`, `deriveSubjectPepper`)
- **Typed UUIDv7 IDs** (`org_`, `act_`, `war_`, `rcpt_`, `pol_`, `sw_`, `key_`, `dec_`)
- **Fail-closed policy evaluator** (`evaluatePolicy`, `findBlockingSwitch`) with critical-risk floors, per-action & daily spend caps, caller `requireApproval` floors, and instant kill switches
- **Signed single-use execution warrants** (`signWarrant`, `verifyWarrantToken` — `war_v1.<payload>.<hmac>`)
- **Hash-chained receipts & offline verifier** (`buildReceipt`, `verifyReceiptChain`, `verifyReceiptRecord`)
- **5 decline reason codes & autonomy ladder** (`evaluateAutonomyTransition`)

## Quick Example

```ts
import { verifyReceiptChain } from "@archwayai/action-ledger-core";

const result = verifyReceiptChain(receipts);
if (!result.ok) throw new Error("Receipt chain tampered!");
```
