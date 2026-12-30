import { describe, expect, it } from "vitest";
import { createWitness, WitnessAssertionError } from "../../src/index.js";
import {
  ResendPayloadConflictError,
  sendResendEmailSafe,
} from "../../examples/resend-email/send-email.js";

describe("RetryWitness resend-email profile & virtual clock", () => {
  it("deduplicates retries within 24h and catches duplicate email after 25h via manual clock", async () => {
    await using witness = await createWitness({
      profile: "resend-email",
      clock: "manual",
    });

    witness.post("/emails", {
      fault: "disconnect-after-commit",
    });

    const payload = {
      from: "onboarding@example.com",
      to: "user-123@example.com",
      subject: "Welcome",
    };

    // Attempt 1 commits eff_001 then drops TCP before HTTP 200
    await expect(
      fetch(`${witness.url}/emails`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": "welcome/user-123",
        },
        body: JSON.stringify(payload),
      }),
    ).rejects.toThrow();

    // Retry after 23h -> HTTP 200 replaying eff_001
    witness.clock.advance({ hours: 23 });
    const at23h = await fetch(`${witness.url}/emails`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "welcome/user-123",
      },
      body: JSON.stringify(payload),
    });
    expect(at23h.status).toBe(200);
    const body23h = (await at23h.json()) as { id: string };
    expect(body23h.id).toBe("eff_001");
    witness.assertEffects(1);
    witness.assertNoExpiredRecommits();

    // Retry after +2h (25h total, past 24h retention) -> commits duplicate eff_002!
    witness.clock.advance({ hours: 2 });
    const at25h = await fetch(`${witness.url}/emails`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "welcome/user-123",
      },
      body: JSON.stringify(payload),
    });
    expect(at25h.status).toBe(200);
    const body25h = (await at25h.json()) as { id: string };
    expect(body25h.id).toBe("eff_002");

    witness.assertStableKey();
    expect(() => witness.assertEffects(1)).toThrow(WitnessAssertionError);
    expect(() => witness.assertNoExpiredRecommits()).toThrow(WitnessAssertionError);
    expect(witness.snapshot().expiredRecommits).toBe(1);
  });

  it("distinguishes retryable 409 concurrent_idempotent_requests from fatal 409 invalid_idempotent_request", async () => {
    await using witness = await createWitness({ profile: "resend-email" });
    witness.post("/emails", {
      faults: ["concurrent-conflict", "success", "success"],
    });

    const retryReasons: string[] = [];
    const sent = await sendResendEmailSafe(
      witness.url,
      { userId: "u-42", to: "u42@example.com", subject: "Hello" },
      {
        onRetry: (_attempt, reason) => {
          retryReasons.push(reason);
        },
      },
    );

    expect(sent.id).toBe("eff_001");
    expect(retryReasons).toEqual(["concurrent_idempotent_requests"]);
    expect(witness.snapshot().concurrentConflicts).toBe(1);
    witness.assertAttempts(2);
    witness.assertEffects(1);

    // Same key with mutated payload -> 409 invalid_idempotent_request -> client MUST NOT retry
    await expect(
      sendResendEmailSafe(witness.url, {
        userId: "u-42",
        to: "different@example.com",
        subject: "Changed payload",
      }),
    ).rejects.toThrow(ResendPayloadConflictError);

    witness.assertAttempts(3);
    witness.assertEffects(1);
    expect(witness.snapshot().conflicts).toBe(1);
  });

  it("returns 409 concurrent_idempotent_requests for real overlapping HTTP requests when inFlightDelayMs is set", async () => {
    await using witness = await createWitness({ profile: "resend-email" });
    witness.post("/emails", {
      inFlightDelayMs: 60,
    });

    const makeReq = () =>
      fetch(`${witness.url}/emails`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": "inflight-race-1",
        },
        body: JSON.stringify({ to: "race@example.com", subject: "Hi" }),
      });

    const [r1, r2] = await Promise.all([makeReq(), makeReq()]);
    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);

    const conflictRes = r1.status === 409 ? r1 : r2;
    const conflictBody = (await conflictRes.json()) as { name?: string };
    expect(conflictBody.name).toBe("concurrent_idempotent_requests");

    witness.assertEffects(1);
    expect(witness.snapshot().concurrentConflicts).toBe(1);
  });

  it("enforces Resend 256-character idempotency key length limit", async () => {
    await using witness = await createWitness({ profile: "resend-email" });
    witness.post("/emails");

    const tooLong = await fetch(`${witness.url}/emails`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "k".repeat(257),
      },
      body: JSON.stringify({ to: "long@example.com" }),
    });
    expect(tooLong.status).toBe(400);
    const errBody = (await tooLong.json()) as { name?: string };
    expect(errBody.name).toBe("invalid_idempotency_key");

    const exact256 = await fetch(`${witness.url}/emails`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "k".repeat(256),
      },
      body: JSON.stringify({ to: "ok@example.com" }),
    });
    expect(exact256.status).toBe(200);
    witness.assertEffects(1);
  });
});
