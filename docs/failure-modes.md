# Failure Modes

| Fault | Downstream behavior | Bug class caught |
|---|---|---|
| `fail-before-commit` | Returns `503` without recording an effect | Missing retry logic or prematurely marking local state complete |
| `disconnect-after-commit` | Commits effect atomically, then destroys the TCP socket before writing HTTP status | Duplicate charges, duplicate emails, duplicate AI agent tool calls caused by missing or unstable idempotency keys |
| `success` | Commits or replays effect and returns status (`201` by default) | Baseline execution and recovery verification |

## Subtle Identity Failure Caught by `assertOperationIdentities`

For 3 attempts representing 2 logical operations (`[op1, op1, op2]`), there are 27 possible key assignments from 3 keys:
- Only **6** are valid (same key on `op1` retries, different key on `op2`).
- Checking only `effects === 2` mistakenly accepts **18** assignments (**12 invalid** ones, such as `op1` changing keys and `op2` accidentally reusing one of them).
- `assertOperationIdentities` enforces a strict bijection between logical operation IDs and idempotency keys.

## What RetryWitness Does Not Claim

- It models downstream HTTP idempotency semantics in-process; real external providers may differ in key TTLs, header parsing, or partial failure modes.
- It does not emulate distributed consensus or prove end-to-end exactly-once execution across external databases.
