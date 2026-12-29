# Changelog

All notable changes to `retrywitness` are documented here.

## [0.1.0] - 2026-12-29

### Added
- Zero-dependency local loopback HTTP witness (`createWitness`, `WitnessTransport`) with `await using` (`AsyncDisposable`) socket cleanup.
- Transport-independent `EffectLedger` with canonical JSON payload hashing, HTTP `409` conflict detection, and redacted key aliases (`A`, `B`, `C`, ...).
- Deterministic per-route fault sequences: `fail-before-commit`, `disconnect-after-commit`, and `success`.
- High-signal assertion suite (`assertAttempts`, `assertEffects`, `assertStableKey`, `assertOperationIdentities`) with vacuous-pass rejection and redacted attempt timelines.
- CLI demo command (`npx retrywitness demo [--json]`).
- Runnable examples for checkout retries, AI agent tool calls (`examples/ai-agent-tool`), and Temporal-style Activities (`examples/temporal-activity`).
- Adversarial, concurrency (100-way dedup), cancellation, property-style bijection tests, and reproducible local benchmark (`npm run bench`).
