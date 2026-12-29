import { describe, expect, it } from "vitest";
import {
  EffectLedger,
  WitnessAssertionError,
  assertAttempts,
  assertEffects,
  assertOperationIdentities,
  assertStableKey,
  canonicalHash,
} from "../../src/index.js";

function commit(
  ledger: EffectLedger,
  overrides: Partial<Parameters<EffectLedger["process"]>[0]> = {},
) {
  return ledger.process({
    method: "POST",
    path: "/charges",
    idempotencyKey: "k1",
    payload: { orderId: "order-1", amount: 100 },
    fault: "success",
    statusCode: 201,
    failureStatusCode: 503,
    ...overrides,
  });
}

describe("EffectLedger", () => {
  it("replays identical key and payload across retries with 1 committed effect", () => {
    const ledger = new EffectLedger();
    const r1 = commit(ledger, { fault: "disconnect-after-commit" });
    const r2 = commit(ledger, { fault: "success" });
    const r3 = commit(ledger, { fault: "success", payload: { amount: 100, orderId: "order-1" } });

    expect(r1.outcome).toBe("disconnected-after-commit");
    expect(r2.outcome).toBe("replayed");
    expect(r3.outcome).toBe("replayed");
    expect(r2.effect?.id).toBe(r1.effect?.id);
    expect(ledger.snapshot().effects).toHaveLength(1);
    expect(ledger.snapshot().attempts).toHaveLength(3);
  });

  it("commits separate effects for distinct keys even with identical payloads", () => {
    const ledger = new EffectLedger();
    commit(ledger, { idempotencyKey: "order-1" });
    commit(ledger, { idempotencyKey: "order-2" });
    expect(ledger.snapshot().effects).toHaveLength(2);
  });

  it("rejects key reuse with a modified payload as HTTP 409 conflict without adding a second effect", () => {
    const ledger = new EffectLedger();
    commit(ledger, { idempotencyKey: "k1", payload: { amount: 100 } });
    const conflict = commit(ledger, { idempotencyKey: "k1", payload: { amount: 250 } });

    expect(conflict.outcome).toBe("conflict");
    expect(conflict.responseStatus).toBe(409);
    expect(ledger.snapshot().effects).toHaveLength(1);
    expect(ledger.snapshot().conflicts).toBe(1);
  });

  it("commits zero effects on fail-before-commit and commits cleanly on retry", () => {
    const ledger = new EffectLedger();
    const first = commit(ledger, { fault: "fail-before-commit" });
    expect(first.outcome).toBe("failed-before-commit");
    expect(first.effect).toBeNull();
    expect(ledger.snapshot().effects).toHaveLength(0);

    const second = commit(ledger, { fault: "success" });
    expect(second.outcome).toBe("committed");
    expect(ledger.snapshot().effects).toHaveLength(1);
  });

  it("treats requests without idempotency keys as non-deduplicated effects", () => {
    const ledger = new EffectLedger();
    commit(ledger, { idempotencyKey: null });
    commit(ledger, { idempotencyKey: null });
    expect(ledger.snapshot().effects).toHaveLength(2);
  });

  it("redacts raw idempotency keys via deterministic aliases", () => {
    const ledger = new EffectLedger();
    const secret = "sk_live_super_secret_token_999";
    commit(ledger, { idempotencyKey: secret });
    const snap = ledger.snapshot();
    expect(snap.attempts[0]?.keyAlias).toBe("A");
    expect(JSON.stringify(snap)).not.toContain(secret);
  });

  it("canonicalizes nested JSON keys deterministically", () => {
    expect(canonicalHash({ b: 2, a: { y: 1, x: 0 } })).toBe(
      canonicalHash({ a: { x: 0, y: 1 }, b: 2 }),
    );
  });

  it("rejects all 12 invalid key combinations out of 27 for 3 attempts across 2 logical operations [op1, op1, op2]", () => {
    // Exhaustive enumeration of 3^3 = 27 key assignments from {k1, k2, k3}
    // for logical operations ["op1", "op1", "op2"].
    // Valid bijective assignments: k[0] === k[1] AND k[2] !== k[0] (3 * 2 = 6 valid).
    // Notice that checking ONLY `effects === 2` passes 18 combinations (6 valid + 12 INVALID)!
    const keys = ["k1", "k2", "k3"] as const;
    let effectCountPassed = 0;
    let identityCheckPassed = 0;

    for (const a of keys) {
      for (const b of keys) {
        for (const c of keys) {
          const ledger = new EffectLedger();
          commit(ledger, { idempotencyKey: a, payload: { v: 1 } });
          commit(ledger, { idempotencyKey: b, payload: { v: 1 } });
          commit(ledger, { idempotencyKey: c, payload: { v: 1 } });
          const snap = ledger.snapshot();

          if (snap.effects.length === 2) {
            effectCountPassed += 1;
          }

          let passedIdentity = true;
          try {
            assertOperationIdentities(snap, ["op1", "op1", "op2"]);
          } catch (err) {
            expect(err).toBeInstanceOf(WitnessAssertionError);
            passedIdentity = false;
          }
          const mathematicallyValid = a === b && c !== a;
          expect(passedIdentity).toBe(mathematicallyValid);
          if (passedIdentity) {
            identityCheckPassed += 1;
          }
        }
      }
    }

    expect(effectCountPassed).toBe(18);
    expect(identityCheckPassed).toBe(6);
    expect(effectCountPassed - identityCheckPassed).toBe(12);
  });

  it("rejects vacuous passes when zero attempts occurred", () => {
    const empty = new EffectLedger().snapshot();
    expect(() => assertAttempts(empty, 1)).toThrow(WitnessAssertionError);
    expect(() => assertEffects(empty, 1)).toThrow(WitnessAssertionError);
    expect(() => assertStableKey(empty)).toThrow(WitnessAssertionError);
  });
});
