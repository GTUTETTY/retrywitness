# Failure Modes

| Fault / Mechanism | Downstream behavior | Bug class caught |
|---|---|---|
| `fail-before-commit` | Returns `503` without recording an effect | Missing retry logic or prematurely marking local state complete |
| `disconnect-after-commit` | Commits effect atomically, then destroys the TCP socket before writing HTTP status | Duplicate charges, duplicate emails, duplicate AI agent tool calls caused by missing or unstable idempotency keys |
| `concurrent-conflict` / `inFlightDelayMs` | Returns `409 concurrent_idempotent_requests` while an identical key is in flight (zero duplicate effect) | Clients that treat all HTTP `409` responses as fatal instead of retrying concurrent lock conflicts and aborting on payload mismatch (`409 invalid_idempotent_request`) |
| `idempotencyTtlMs` + `clock: "manual"` | Evicts key deduplication once virtual time crosses the provider's retention window (e.g. `24h` in `resend-email`) | Delayed retries or DLQ replays that reuse the exact same key after the provider stopped remembering it, causing duplicate side effects even when `assertStableKey()` passes |
| `success` | Commits or replays effect and returns status (`201` default, `200` on `resend-email`) | Baseline execution and recovery verification |

## Subtle Identity Failure Caught by `assertOperationIdentities`

For 3 attempts representing 2 logical operations (`[op1, op1, op2]`), there are 27 possible key assignments from 3 keys:
- Only **6** are valid (same key on `op1` retries, different key on `op2`).
- Checking only `effects === 2` mistakenly accepts **18** assignments (**12 invalid** ones, such as `op1` changing keys and `op2` accidentally reusing one of them).
- `assertOperationIdentities` enforces a strict bijection between logical operation IDs and idempotency keys.

## What RetryWitness Does Not Claim

- It models downstream HTTP idempotency semantics in-process; real external providers may differ in key TTLs, header parsing, or partial failure modes.
- Provider profiles (`resend-email@2026-12`) encode documented API semantics for local testing and do not claim 100% behavioral parity with live third-party backends.
- It does not emulate distributed consensus or prove end-to-end exactly-once execution across external databases.
