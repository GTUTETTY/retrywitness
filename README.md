# RetryWitness

**Catch duplicate side effects caused by retries.**

Test what happens when an API commits your request, then the connection drops before your application receives the response.

- Real local HTTP server (`node:http`), zero runtime dependencies
- Deterministic fault sequences (`fail-before-commit`, `disconnect-after-commit`, `success`)
- Independent effect ledger with payload-conflict detection and redacted key aliases
- Verifies both retry stability and multi-operation key independence
- Works locally and in CI with no Docker, no external services, and no API keys

## Quick Example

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

When a retry loop generates a fresh key per attempt (`payBroken`), RetryWitness fails with a redacted, ordered timeline:

```text
Idempotency key changed on attempt 2.

  Attempt 1  POST /charges  key=A
             Effect committed (eff_001) -> Connection closed before response

  Attempt 2  POST /charges  key=B
             Effect committed (eff_002) -> HTTP 201

Diagnosis: Idempotency key must remain identical across retries of the same logical operation.

Expected: A -> A
Received: A -> B
```

## Why Effect Counting Alone Is Not Enough

A handler that accidentally reuses a constant key across separate orders still produces 1 effect on a single-order test while silently dropping a second customer's order. Use `witness.assertOperationIdentities(["order-101", "order-101", "order-102"])` to verify both retry stability and distinctness across independent operations.

## Guarantees and Limitations

RetryWitness verifies your application's retry and idempotency behavior against a controlled, deterministic downstream HTTP model. Passing RetryWitness proves your client handles the configured failure boundaries cleanly; it does not prove exactly-once semantics in an arbitrary third-party production service.

See [docs/architecture.md](docs/architecture.md) and [docs/failure-modes.md](docs/failure-modes.md).
