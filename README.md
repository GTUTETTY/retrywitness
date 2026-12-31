# RetryWitness

**Catch duplicate side effects caused by retries — including after idempotency keys expire.**

Test what happens when an API commits your request, then the connection drops before your application receives the response, or when a delayed retry / DLQ replay arrives after the provider's deduplication window expires.

- Real local HTTP server (`node:http`), zero runtime dependencies
- Deterministic fault sequences (`fail-before-commit`, `disconnect-after-commit`, `concurrent-conflict`, `success`)
- Manual virtual clock (`witness.clock.advance({ hours: 25 })`) and provider profiles (starting with `resend-email`: 24h TTL, `409 invalid_idempotent_request`, `409 concurrent_idempotent_requests`, 256-char key limit)
- Independent effect ledger with payload-conflict detection and redacted key aliases
- Verifies retry stability, TTL safety, and multi-operation key independence
- Works locally and in CI with no Docker, no external services, and no API keys

## Try It in 10 Seconds

```bash
npx retrywitness demo
npx retrywitness demo expiry
```

```text
RetryWitness v0.1.0 — Idempotency TTL Expiry Demo (profile: resend-email, 24h TTL)
Local loopback HTTP server + manual virtual clock, zero sleeps.

Same logical operation. Same idempotency key. Same payload.

Retry Delay              Attempts  Emails  Result
-------------------------------------------------------------------
Retry after  1 second    2         1 email  PASS
Retry after 23 hours     2         1 email  PASS
Retry after 25 hours     2         2 emails FAIL (TTL expired!)

Captured failure diagnostic (25h retry):
-------------------------------------------------------------------
Expected 1 committed effect(s), received 2.

  Attempt 1  POST /emails  key=A  t=+0s
             Effect committed (eff_001) -> Connection closed before response

  Attempt 2  POST /emails  key=A  t=+25h
             Effect committed (eff_002) -> HTTP 200 [prior key A expired after 24h; replaces eff_001]

Diagnosis: Retry arrived after the provider's idempotency retention window expired (24h), committing a duplicate side effect even though the idempotency key was reused.

Key sequence: A -> A
-------------------------------------------------------------------
Fix: cap retry/DLQ replay horizon below the provider's 24h TTL, or reconcile before retrying.
```

Pass `--json` (`npx retrywitness demo --json` or `npx retrywitness demo expiry --json`) for machine-readable output.

## Quick SDK Examples

```bash
npm install -D retrywitness
```

### 1. Lost Response After Commit

```ts
import { test } from "vitest";
import { createWitness } from "retrywitness";
import { paySafe } from "./examples/checkout/checkout.js";

test("checkout survives a lost payment response", async () => {
  await using witness = await createWitness();

  witness.post("/charges", {
    idempotencyKey: "Idempotency-Key",
    fault: "disconnect-after-commit",
  });

  await paySafe(witness.url, { orderId: "order-123", amount: 100 });

  witness.assertAttempts(2);
  witness.assertEffects(1);
  witness.assertStableKey();
});
```

### 2. Provider Retention Window (Virtual Clock + `resend-email` Profile)

```ts
import { test } from "vitest";
import { createWitness } from "retrywitness";

test("detects duplicate email when a retry exceeds Resend's 24h retention window", async () => {
  await using witness = await createWitness({
    profile: "resend-email",
    clock: "manual",
  });

  witness.post("/emails", { fault: "disconnect-after-commit" });

  await sendWelcomeEmail(witness.url, "user-123"); // commits eff_001, then drops TCP
  witness.clock.advance({ hours: 25 });            // deterministic virtual time, zero sleep
  await sendWelcomeEmail(witness.url, "user-123"); // same key, past 24h -> eff_002

  witness.assertStableKey();           // passes (key was A -> A)
  witness.assertNoExpiredRecommits();  // fails with exact TTL diagnostic
  witness.assertEffects(1);            // fails: expected 1, received 2
});
```

## Why Effect Counting Alone Is Not Enough

A handler that accidentally reuses a constant key across separate orders still produces 1 effect on a single-order test while silently dropping a second customer's order. Use `witness.assertOperationIdentities(["order-101", "order-101", "order-102"])` to verify both retry stability and distinctness across independent operations.

## Included Real-World Examples

- **`examples/checkout/checkout.ts`** — Broken vs. safe payment retry loop under `disconnect-after-commit`.
- **`examples/resend-email/send-email.ts`** — Resend-compatible client distinguishing retryable `409 concurrent_idempotent_requests` from fatal `409 invalid_idempotent_request`.
- **`examples/incident-alert/alert-dispatch.ts`** — Preventing duplicate on-call pages when an alerting webhook times out after committing while preserving distinct incident/recovery transitions.
- **`examples/billing-webhook/usage-event.ts`** — Reconciling concurrent duplicate metered-billing / entitlement webhook deliveries via `inFlightDelayMs` (`409` lock backoff) to exactly 1 billed effect.
- **`examples/ai-agent-tool/tool-call.ts`** — Preventing duplicate external tickets/actions when an AI agent retries a tool call using a deterministic `(conversationId, toolCallId)` key.
- **`examples/temporal-activity/activity.ts`** — Verifying Temporal Activity retry safety with a `workflowId:runId:activityId` key (never keyed by `attempt`).
- **`labs/temporal-worker/`** — Isolated integration workspace running a real Temporal local test server, real Temporal Worker, and real Activity retries against `RetryWitness` (catching both per-attempt key bugs and cross-workflow-run key bugs while keeping the core package zero-dependency).

## Measured Local Benchmark (`npm run bench`)

Run `npm run bench` to reproduce on your machine. Measured on Node `v24.19.0` (`win32 x64`, 12 vCPUs):

- **In-memory ledger (10,000 commit/replay ops):** `95.8 ms` (`104,350 ops/s`)
- **Witness create + close (50 loopback cycles):** `91.9 ms` (`1.84 ms/cycle`)
- **100 concurrent HTTP requests sharing 1 key:** `221.0 ms` (`100` HTTP `201`, `1` committed effect)

## Guarantees and Limitations

RetryWitness verifies your application's retry and idempotency behavior against a controlled, deterministic downstream HTTP model. Versioned provider profiles (such as `resend-email@2026-12`) encode documented retention windows and `409` error contracts for local testing; they do not claim 100% parity with live third-party services or prove end-to-end exactly-once semantics in production.

See [docs/architecture.md](docs/architecture.md), [docs/failure-modes.md](docs/failure-modes.md), and [CHANGELOG.md](CHANGELOG.md).
