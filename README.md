# RetryWitness

**Catch duplicate side effects caused by retries.**

Test what happens when an API commits your request, then the connection drops before your application receives the response.

- Real local HTTP server (`node:http`), zero runtime dependencies
- Deterministic fault sequences (`fail-before-commit`, `disconnect-after-commit`, `success`)
- Independent effect ledger with payload-conflict detection and redacted key aliases
- Verifies both retry stability and multi-operation key independence
- Works locally and in CI with no Docker, no external services, and no API keys

## Try It in 10 Seconds

```bash
npx retrywitness demo
```

```text
RetryWitness v0.1.0 — Deterministic Retry Side-Effect Demo
Local loopback HTTP server, zero external services.

Scenario                         Worker   Attempts  Effects  Result
-------------------------------------------------------------------
Normal execution                 unsafe   1         1        PASS
Lost response after commit       unsafe   2         2        FAIL (duplicate!)
Lost response after commit       safe     2         1        PASS
Two distinct orders + retry      safe     3         2        PASS

Captured failure diagnostic (unsafe worker):
-------------------------------------------------------------------
Expected 1 committed effect(s), received 2.

  Attempt 1  POST /charges  key=A
             Effect committed (eff_001) -> Connection closed before response

  Attempt 2  POST /charges  key=B
             Effect committed (eff_002) -> HTTP 201

Diagnosis: Idempotency key changed between attempts, causing duplicate side effects.

Key sequence: A -> B
-------------------------------------------------------------------
Fix: bind Idempotency-Key to the logical orderId before the retry loop.
```

Pass `--json` (`npx retrywitness demo --json`) for machine-readable output.

## Quick SDK Example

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

## Why Effect Counting Alone Is Not Enough

A handler that accidentally reuses a constant key across separate orders still produces 1 effect on a single-order test while silently dropping a second customer's order. Use `witness.assertOperationIdentities(["order-101", "order-101", "order-102"])` to verify both retry stability and distinctness across independent operations.

## Included Real-World Examples

- **`examples/checkout/checkout.ts`** — Broken vs. safe payment retry loop under `disconnect-after-commit`.
- **`examples/ai-agent-tool/tool-call.ts`** — Preventing duplicate external tickets/actions when an AI agent retries a tool call using a deterministic `(conversationId, toolCallId)` key.
- **`examples/temporal-activity/activity.ts`** — Verifying Temporal Activity retry safety with a `workflowId:runId:activityId` key (never keyed by `attempt`).

## Measured Local Benchmark (`npm run bench`)

Run `npm run bench` to reproduce on your machine. Measured on Node `v24.19.0` (`win32 x64`, 12 vCPUs):

- **In-memory ledger (10,000 commit/replay ops):** `95.8 ms` (`104,350 ops/s`)
- **Witness create + close (50 loopback cycles):** `91.9 ms` (`1.84 ms/cycle`)
- **100 concurrent HTTP requests sharing 1 key:** `221.0 ms` (`100` HTTP `201`, `1` committed effect)

## Guarantees and Limitations

RetryWitness verifies your application's retry and idempotency behavior against a controlled, deterministic downstream HTTP model. Passing RetryWitness proves your client handles the configured failure boundaries cleanly; it does not prove exactly-once semantics in an arbitrary third-party production service.

See [docs/architecture.md](docs/architecture.md), [docs/failure-modes.md](docs/failure-modes.md), and [CHANGELOG.md](CHANGELOG.md).
