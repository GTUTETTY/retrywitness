# Changelog

All notable changes to `retrywitness` are documented here.

## [0.1.1] - 2026-12-31

### Added
- Isolated real Temporal Worker integration lab (`labs/temporal-worker/`) proving both per-attempt duplicate charges and cross-workflow-run duplicate charges against a live local Temporal Server + Worker while keeping `retrywitness` zero-dependency.
- GitHub Actions workflow (`labs-temporal.yml`) verifying the real Temporal Worker lab on Linux CI.

### Fixed
- **Node 20.0–20.3 CLI compatibility:** Replaced `await using` inside `src/cli.ts` and `src/demo-expiry.ts` with explicit `try / finally { await witness.close(); }` so the CLI never requires runtime `Symbol.asyncDispose` on older Node 20 patch versions.
- **Per-route TTL diagnostics:** Recorded per-effect `ttlMs` and per-attempt `expiredPriorTtlMs` so routes overriding the witness/profile TTL (e.g. `idempotencyTtlMs: 0`) report their exact window (`0ms`) instead of the profile default (`24h`).
- **Pre-lock key validation:** Validated provider key length constraints (`<= 256` chars in `resend-email`) before acquiring `inFlightKeys` locks so concurrent oversized keys consistently return `400 invalid_idempotency_key` instead of `409`.
- **Snapshot & responseBody immutability:** Deep-cloned and deep-froze stored `responseBody` payloads so mutating a snapshot cannot corrupt future replays.
- **Monotonic clock & Date bounds:** Enforced monotonic `WitnessClock.set()` and `MAX_EPOCH_MS` bounds (`8_640_000_000_000_000`) to prevent `Invalid time value` errors.
- **Empty key normalization & error boundary:** Normalized whitespace-only `Idempotency-Key` headers to `hasKey: false` on invalid requests, and caught synchronous callback exceptions in `WitnessTransport` cleanly with HTTP `500`.
- **Test isolation:** Added `vitest.config.ts` excluding `labs/**` from core test runs.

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
