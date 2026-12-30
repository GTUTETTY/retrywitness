# Changelog

All notable changes to `retrywitness` are documented here.

## [0.1.0] - 2026-12-30

### Added
- Zero-dependency local loopback HTTP witness (`createWitness`, `WitnessTransport`) with `await using` (`AsyncDisposable`) socket cleanup.
- Transport-independent `EffectLedger` with canonical JSON payload hashing, HTTP `409` conflict detection, TTL retention tracking, and redacted key aliases (`A`, `B`, `C`, ...).
- Deterministic manual virtual clock (`clock: "manual"`, `witness.clock.advance(...)`) for zero-sleep idempotency TTL expiration tests.
- Documented, versioned `resend-email` provider profile (`resend-email@2026-12`: 24h key retention, `409 invalid_idempotent_request` payload conflict, `409 concurrent_idempotent_requests` lock conflict, 256-char key limit).
- Deterministic per-route fault sequences: `fail-before-commit`, `disconnect-after-commit`, `concurrent-conflict`, and `success`, plus real in-flight overlap testing via `inFlightDelayMs`.
- High-signal assertion suite (`assertAttempts`, `assertEffects`, `assertStableKey`, `assertOperationIdentities`, `assertNoExpiredRecommits`) with vacuous-pass rejection and redacted attempt timelines.
- CLI demo commands: `npx retrywitness demo [--json]` and `npx retrywitness demo expiry [--json]`.
- Runnable examples for checkout retries, Resend 409 handling (`examples/resend-email`), AI agent tool calls (`examples/ai-agent-tool`), and Temporal-style Activities (`examples/temporal-activity`).
- Adversarial, concurrency (100-way dedup), cancellation, TTL boundary, property-style bijection tests, and reproducible local benchmark (`npm run bench`).
