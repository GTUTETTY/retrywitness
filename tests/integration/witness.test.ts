import { describe, expect, it } from "vitest";
import { createWitness, WitnessAssertionError } from "../../src/index.js";
import { payBroken, paySafe } from "../../examples/checkout/checkout.js";

describe("RetryWitness HTTP integration", () => {
  it("catches duplicate side effects from broken checkout on disconnect-after-commit", async () => {
    await using witness = await createWitness();
    witness.post("/charges", {
      idempotencyKey: "Idempotency-Key",
      fault: "disconnect-after-commit",
    });

    await payBroken(witness.url, { orderId: "order-123", amount: 100 });

    witness.assertAttempts(2);
    expect(() => witness.assertEffects(1)).toThrow(WitnessAssertionError);
    try {
      witness.assertStableKey();
      expect.unreachable("assertStableKey should have failed");
    } catch (err) {
      expect(err).toBeInstanceOf(WitnessAssertionError);
      const msg = (err as Error).message;
      expect(msg).toContain("Attempt 1");
      expect(msg).toContain("Connection closed before response");
      expect(msg).toContain("Expected: A -> A");
      expect(msg).toContain("Received: A -> B");
    }
  });

  it("passes safe checkout on disconnect-after-commit and preserves independence across two orders", async () => {
    await using witness = await createWitness();
    witness.post("/charges", {
      idempotencyKey: "Idempotency-Key",
      faults: ["disconnect-after-commit", "success", "success"],
    });

    const first = await paySafe(witness.url, { orderId: "order-101", amount: 4900 });
    const second = await paySafe(witness.url, { orderId: "order-102", amount: 4900 });

    expect(first.id).not.toBe(second.id);
    witness.assertAttempts(3);
    witness.assertEffects(2);
    witness.assertOperationIdentities(["order-101", "order-101", "order-102"]);
  });

  it("recovers cleanly from fail-before-commit without duplicating effects", async () => {
    await using witness = await createWitness();
    witness.post("/charges", {
      idempotencyKey: "Idempotency-Key",
      fault: "fail-before-commit",
    });

    await paySafe(witness.url, { orderId: "order-200", amount: 1500 });

    witness.assertAttempts(2);
    witness.assertEffects(1);
    witness.assertStableKey();
  });

  it("deduplicates 50 concurrent HTTP requests sharing one idempotency key to exactly 1 effect", async () => {
    await using witness = await createWitness();
    witness.post("/charges", { idempotencyKey: "Idempotency-Key" });

    const responses = await Promise.all(
      Array.from({ length: 50 }, () =>
        fetch(`${witness.url}/charges`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": "concurrent-order-1",
          },
          body: JSON.stringify({ orderId: "concurrent-order-1", amount: 500 }),
        }),
      ),
    );

    expect(responses.every((r) => r.status === 201)).toBe(true);
    witness.assertAttempts(50);
    witness.assertEffects(1);
    witness.assertStableKey();
  });

  it("isolates parallel witnesses and enforces body size limits & malformed JSON rejection", async () => {
    await using w1 = await createWitness({ maxBodyBytes: 64 });
    await using w2 = await createWitness();

    w1.post("/charges");
    w2.post("/charges");

    const badJson = await fetch(`${w1.url}/charges`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": "bad" },
      body: "{not-json",
    });
    expect(badJson.status).toBe(400);

    const tooBig = await fetch(`${w1.url}/charges`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": "big" },
      body: JSON.stringify({ pad: "x".repeat(200) }),
    });
    expect(tooBig.status).toBe(413);

    const okOther = await fetch(`${w2.url}/charges`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": "clean" },
      body: JSON.stringify({ amount: 10 }),
    });
    expect(okOther.status).toBe(201);

    expect(w1.snapshot().effects).toHaveLength(0);
    expect(w2.snapshot().effects).toHaveLength(1);
  });
});
