# retrywitness

Local HTTP test harness for catching duplicate side effects from retries in TypeScript and Node.js.

It starts a loopback `node:http` server on an ephemeral port, tracks committed effects in an in-memory ledger keyed by `(method, path, Idempotency-Key)`, and injects deterministic faults such as dropping the TCP socket after a write commits, returning HTTP `409` lock conflicts, or expiring idempotency keys using a manual virtual clock.

No Docker, no live API keys, and zero runtime dependencies.

## Install

```bash
npm install -D retrywitness
```

Requires Node.js 20+.

## Quick example

```ts
import { test } from "vitest";
import { createWitness } from "retrywitness";
import { paySafe } from "./examples/checkout/checkout.js";

test("checkout does not double-charge after a dropped response", async () => {
  const witness = await createWitness();
  try {
    witness.post("/charges", {
      idempotencyKey: "Idempotency-Key",
      fault: "disconnect-after-commit",
    });

    await paySafe(witness.url, { orderId: "order-123", amount: 100 });

    witness.assertAttempts(2);
    witness.assertEffects(1);
    witness.assertStableKey();
  } finally {
    await witness.close();
  }
});
```

On Node 20.4+, `await using witness = await createWitness()` also works.

## CLI demos

```bash
npx retrywitness demo
npx retrywitness demo expiry
```

`demo expiry` runs a local loopback test with the `resend-email` profile (24h key retention) and a manual virtual clock:

```text
retrywitness 0.1.1 - idempotency TTL expiry demo (profile: resend-email, 24h TTL)

Retry Delay              Attempts  Emails  Result
-------------------------------------------------------------------
Retry after  1 second    2         1 email  PASS
Retry after 23 hours     2         1 email  PASS
Retry after 25 hours     2         2 emails FAIL (TTL expired)

25h retry diagnostic:
-------------------------------------------------------------------
Expected 1 committed effect(s), received 2.

  Attempt 1  POST /emails  key=A  t=+0ms
             Effect committed (eff_001) -> Connection closed before response

  Attempt 2  POST /emails  key=A  t=+25h
             Effect committed (eff_002) -> HTTP 200 [prior key A expired after 24h; replaces eff_001]

Diagnosis: Retry arrived after the provider's idempotency retention window expired (24h), committing a duplicate side effect even though the idempotency key was reused.

Key sequence: A -> A
-------------------------------------------------------------------
```

Pass `--json` to either command for JSON output.

## Virtual clock and provider profiles

Provider idempotency stores expire. With `clock: "manual"` and `profile: "resend-email"`, you can test 24-hour key retention, 256-character key limits, and both Resend `409` responses (`concurrent_idempotent_requests` vs `invalid_idempotent_request`) without sleeping:

```ts
const witness = await createWitness({
  profile: "resend-email",
  clock: "manual",
});

witness.post("/emails", { fault: "disconnect-after-commit" });

await sendWelcomeEmail(witness.url, "user-123"); // commits eff_001, closes socket
witness.clock.advance({ hours: 25 });
await sendWelcomeEmail(witness.url, "user-123"); // same key, past 24h -> commits eff_002

witness.assertStableKey();          // passes (key was A -> A)
witness.assertNoExpiredRecommits(); // throws with TTL details
witness.assertEffects(1);           // throws: expected 1, got 2
```

To test concurrent in-flight `409` lock collisions against real overlapping HTTP requests, set `inFlightDelayMs` on the route or inject `"concurrent-conflict"` in `faults`.

## Checking key independence

Counting effects alone misses bugs where a handler hardcodes or leaks the same idempotency key across two different orders. `witness.assertOperationIdentities(["order-101", "order-101", "order-102"])` checks both sides: retries of the same operation must send the same key, and distinct operations must send distinct keys.

Raw idempotency keys are redacted to short aliases (`A`, `B`, `C`) in error messages and snapshots.

## Examples

- `examples/checkout/checkout.ts`: broken vs safe retry loop under `disconnect-after-commit`.
- `examples/resend-email/send-email.ts`: branching on retryable `409 concurrent_idempotent_requests` vs fatal `409 invalid_idempotent_request`.
- `examples/incident-alert/alert-dispatch.ts`: deduplicating on-call alert pages across retries while keeping failing and recovery transitions separate.
- `examples/billing-webhook/usage-event.ts`: handling concurrent duplicate usage-event deliveries with `inFlightDelayMs` and `409` backoff.
- `examples/ai-agent-tool/tool-call.ts`: scoping tool-call keys to `(conversationId, toolCallId)`.
- `examples/temporal-activity/activity.ts`: unit-testing an Activity handler with a `workflowId:runId:activityId` key.
- `labs/temporal-worker/`: separate workspace (not bundled in the npm package) that runs a real local Temporal Server, Temporal Worker, and Activity retries against `retrywitness`, showing both per-attempt and cross-workflow-run duplicate charges.

## Benchmarks

Run `npm run bench` locally. On Node `v24.19.0` (`win32 x64`):

- 10,000 ledger commit/replay ops: ~110 ms
- 50 witness create/close loopback cycles: ~53-90 ms
- 100 concurrent HTTP requests on one key: ~176-244 ms (`100` HTTP `201`, `1` committed effect)

## Scope

`retrywitness` checks your client's retry loop and key handling against a local HTTP model. Versioned profiles such as `resend-email@2026-12` reflect documented API rules for local tests; they do not claim full parity with live third-party services or prove end-to-end exactly-once execution across external databases.

More details in [docs/architecture.md](docs/architecture.md), [docs/failure-modes.md](docs/failure-modes.md), and [CHANGELOG.md](CHANGELOG.md).
