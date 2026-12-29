import { describe, expect, it } from "vitest";
import {
  createWitness,
  EffectLedger,
  WitnessAssertionError,
  assertOperationIdentities,
} from "../../src/index.js";
import {
  invokeCreateTicketBroken,
  invokeCreateTicketSafe,
} from "../../examples/ai-agent-tool/tool-call.js";
import {
  sendInvoiceActivity,
  type ActivityContextInfo,
} from "../../examples/temporal-activity/activity.js";

describe("RetryWitness adversarial & stress suite", () => {
  it("deduplicates 100 concurrent identical-key requests to exactly 1 effect", async () => {
    await using witness = await createWitness();
    witness.post("/charges");

    const results = await Promise.all(
      Array.from({ length: 100 }, () =>
        fetch(`${witness.url}/charges`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": "race-key-100",
          },
          body: JSON.stringify({ orderId: "order-race", amount: 2500 }),
        }).then((r) => r.status),
      ),
    );

    expect(results.every((s) => s === 201)).toBe(true);
    witness.assertAttempts(100);
    witness.assertEffects(1);
    witness.assertStableKey();
  });

  it("commits 100 independent effects when 100 requests use distinct keys with identical payloads", async () => {
    await using witness = await createWitness();
    witness.post("/charges");

    const results = await Promise.all(
      Array.from({ length: 100 }, (_, i) =>
        fetch(`${witness.url}/charges`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": `independent-op-${i}`,
          },
          body: JSON.stringify({ sku: "coffee-1", amount: 500 }),
        }).then((r) => r.status),
      ),
    );

    expect(results.every((s) => s === 201)).toBe(true);
    witness.assertAttempts(100);
    witness.assertEffects(100);
  });

  it("keeps committed effect visible even when client aborts right after commit", async () => {
    await using witness = await createWitness();
    witness.post("/charges", { fault: "disconnect-after-commit" });

    const controller = new AbortController();
    await expect(
      fetch(`${witness.url}/charges`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": "cancel-op-1",
        },
        body: JSON.stringify({ orderId: "cancel-1", amount: 900 }),
        signal: controller.signal,
      }),
    ).rejects.toThrow();

    // Even though the client saw a network failure, the effect is durably recorded
    const snap = witness.snapshot();
    expect(snap.effects).toHaveLength(1);
    expect(snap.disconnects).toBe(1);

    // Retry with same key replays cleanly instead of double-charging
    const retry = await fetch(`${witness.url}/charges`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "cancel-op-1",
      },
      body: JSON.stringify({ orderId: "cancel-1", amount: 900 }),
    });
    expect(retry.status).toBe(201);
    witness.assertAttempts(2);
    witness.assertEffects(1);
    witness.assertStableKey();
  });

  it("releases server socket cleanly when a test assertion throws inside await using", async () => {
    let leakedUrl = "";
    await expect(async () => {
      await using witness = await createWitness();
      leakedUrl = witness.url;
      witness.post("/charges");
      witness.assertAttempts(1); // throws because 0 requests happened
    }).rejects.toThrow(WitnessAssertionError);

    // Server must already be closed after block exit
    await expect(fetch(`${leakedUrl}/charges`, { method: "POST" })).rejects.toThrow();
  });

  it("rejects constant-key bug across independent operations via assertOperationIdentities", async () => {
    await using witness = await createWitness();
    witness.post("/charges");

    for (const orderId of ["order-1", "order-2"]) {
      const res = await fetch(`${witness.url}/charges`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": "HARDCODED_GLOBAL_KEY",
        },
        body: JSON.stringify({ amount: 100 }),
      });
      expect(res.status).toBe(201);
      void orderId;
    }

    // Naive stable-key check would miss this bug, but assertOperationIdentities catches it!
    witness.assertStableKey();
    expect(() => witness.assertOperationIdentities(["order-1", "order-2"])).toThrow(
      WitnessAssertionError,
    );
  });

  it("returns HTTP 404 for unconfigured routes and HTTP 409 for key reuse with modified payload", async () => {
    await using witness = await createWitness();
    witness.post("/charges");

    const notFound = await fetch(`${witness.url}/unknown`, { method: "POST" });
    expect(notFound.status).toBe(404);

    const first = await fetch(`${witness.url}/charges`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": "k-drift" },
      body: JSON.stringify({ amount: 100 }),
    });
    expect(first.status).toBe(201);

    const conflict = await fetch(`${witness.url}/charges`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": "k-drift" },
      body: JSON.stringify({ amount: 999 }),
    });
    expect(conflict.status).toBe(409);
    expect(witness.snapshot().conflicts).toBe(1);
    expect(witness.snapshot().effects).toHaveLength(1);
  });

  it("catches AI agent duplicate tool calls and verifies safe deterministic toolCallId keys", async () => {
    await using brokenWitness = await createWitness();
    brokenWitness.post("/tickets", { fault: "disconnect-after-commit" });

    await invokeCreateTicketBroken(brokenWitness.url, {
      conversationId: "conv-77",
      toolCallId: "tc-1",
      subject: "Refund request",
      priority: "high",
    });
    brokenWitness.assertAttempts(2);
    expect(() => brokenWitness.assertEffects(1)).toThrow(WitnessAssertionError);

    await using safeWitness = await createWitness();
    safeWitness.post("/tickets", {
      faults: ["disconnect-after-commit", "success", "success"],
    });

    const t1 = await invokeCreateTicketSafe(safeWitness.url, {
      conversationId: "conv-77",
      toolCallId: "tc-1",
      subject: "Refund request",
      priority: "high",
    });
    const t2 = await invokeCreateTicketSafe(safeWitness.url, {
      conversationId: "conv-77",
      toolCallId: "tc-2",
      subject: "Refund request",
      priority: "high",
    });
    expect(t1.id).not.toBe(t2.id);
    safeWitness.assertAttempts(3);
    safeWitness.assertEffects(2);
    safeWitness.assertOperationIdentities(["tc-1", "tc-1", "tc-2"]);
  });

  it("verifies Temporal Activity retry survives disconnect-after-commit with workflowId:runId:activityId key", async () => {
    await using witness = await createWitness();
    witness.post("/invoices", {
      faults: ["disconnect-after-commit", "success"],
    });

    const baseInfo: Omit<ActivityContextInfo, "attempt"> = {
      workflowExecution: { workflowId: "billing-wf-42", runId: "run-abc" },
      activityId: "send-invoice-1",
    };
    const input = {
      invoiceId: "inv-42",
      customerEmail: "ops@example.com",
      amountCents: 8400,
    };

    // Attempt 1 crashes/loses response after provider commits
    await expect(
      sendInvoiceActivity(witness.url, { ...baseInfo, attempt: 1 }, input),
    ).rejects.toThrow();

    // Temporal retries Activity with attempt=2
    const receipt = await sendInvoiceActivity(
      witness.url,
      { ...baseInfo, attempt: 2 },
      input,
    );
    expect(receipt.id).toBe("eff_001");
    witness.assertAttempts(2);
    witness.assertEffects(1);
    witness.assertStableKey();
  });

  it("passes 25 sequential witness lifecycle cycles with zero port/socket leaks", async () => {
    for (let i = 0; i < 25; i += 1) {
      await using witness = await createWitness();
      witness.post("/ping", { fault: "disconnect-after-commit" });
      await expect(
        fetch(`${witness.url}/ping`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "Idempotency-Key": `cycle-${i}` },
          body: JSON.stringify({ i }),
        }),
      ).rejects.toThrow();
      const res = await fetch(`${witness.url}/ping`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": `cycle-${i}` },
        body: JSON.stringify({ i }),
      });
      expect(res.status).toBe(201);
      witness.assertAttempts(2);
      witness.assertEffects(1);
      witness.assertStableKey();
    }
  });

  it("verifies deterministic pseudo-random operation/key sequences against mathematical bijection", () => {
    // Deterministic LCG for reproducible property-style verification (200 trials)
    let seed = 0x51a7f3;
    const nextInt = (bound: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % bound;
    };

    for (let trial = 0; trial < 200; trial += 1) {
      const ledger = new EffectLedger();
      const opCount = 2 + nextInt(3); // 2..4 logical operations
      const attemptCount = opCount + nextInt(4);
      const ops: string[] = [];
      const keys: string[] = [];

      for (let i = 0; i < attemptCount; i += 1) {
        const op = `op_${nextInt(opCount)}`;
        const key = `key_${nextInt(opCount + 1)}`;
        ops.push(op);
        keys.push(key);
        ledger.process({
          method: "POST",
          path: "/items",
          idempotencyKey: key,
          payload: { trial },
          fault: "success",
          statusCode: 201,
          failureStatusCode: 503,
        });
      }

      // Compute exact mathematical bijection predicate
      const opToKey = new Map<string, string>();
      const keyToOp = new Map<string, string>();
      let expectedValid = true;
      for (let i = 0; i < ops.length; i += 1) {
        const op = ops[i]!;
        const key = keys[i]!;
        if (opToKey.has(op) && opToKey.get(op) !== key) {
          expectedValid = false;
          break;
        }
        if (keyToOp.has(key) && keyToOp.get(key) !== op) {
          expectedValid = false;
          break;
        }
        opToKey.set(op, key);
        keyToOp.set(key, op);
      }

      let actualValid = true;
      try {
        assertOperationIdentities(ledger.snapshot(), ops);
      } catch (err) {
        expect(err).toBeInstanceOf(WitnessAssertionError);
        actualValid = false;
      }
      expect(actualValid).toBe(expectedValid);
    }
  });
});
