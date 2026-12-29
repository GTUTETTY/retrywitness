# Architecture

RetryWitness is intentionally split into three small, independently testable layers with zero runtime dependencies:

1. **`EffectLedger` (`src/ledger.ts`):** Pure, deterministic state machine independent of HTTP sockets or timers. Canonicalizes JSON request bodies to detect payload drift on key reuse (`HTTP 409`), assigns redacted aliases (`A`, `B`, `C`, ...) so raw idempotency keys never leak into failure logs, and emits frozen immutable snapshots.
2. **`WitnessTransport` (`src/transport.ts`):** Local loopback `node:http` server bound to an ephemeral port (`127.0.0.1:0`). Tracks active sockets explicitly so `close()` and `await using` always release resources immediately even after abrupt disconnects or thrown assertions. Enforces bounded request body reads (`maxBodyBytes`) and deterministic per-route fault sequences.
3. **`assertions` (`src/assertions.ts`):** High-signal invariant checks (`assertAttempts`, `assertEffects`, `assertStableKey`, `assertOperationIdentities`) that reject vacuous zero-request passes and render redacted attempt timelines.

## Commit Ordering on `disconnect-after-commit`

1. Request body is fully read and parsed.
2. `EffectLedger.process()` atomically commits the effect (or detects an existing replay/conflict).
3. Only **after** the commit succeeds in memory does `WitnessTransport` call `req.socket.destroy()` without writing response bytes.
4. No `sleep()` or wall-clock race is involved: the effect is guaranteed committed before the client observes the socket drop.
