import { describe, expect, it } from "vitest";
import {
  EffectLedger,
  WitnessAssertionError,
  WitnessClock,
  assertEffects,
  assertNoExpiredRecommits,
  assertStableKey,
  durationToMs,
  resolveProviderProfile,
} from "../../src/index.js";

describe("WitnessClock", () => {
  it("advances manual virtual time deterministically without real sleeping", () => {
    const start = Date.UTC(2026, 5, 1, 12, 0, 0);
    const clock = new WitnessClock("manual", start);

    expect(clock.nowMs()).toBe(start);
    expect(clock.elapsedMs()).toBe(0);

    clock.advance({ hours: 23, minutes: 59, seconds: 59 });
    expect(clock.elapsedMs()).toBe(86_399_000);

    clock.advance(1_000);
    expect(clock.elapsedMs()).toBe(86_400_000);
    expect(clock.nowIso()).toBe("2026-06-02T12:00:00.000Z");

    clock.set(new Date("2026-06-03T00:00:00.000Z"));
    expect(clock.nowIso()).toBe("2026-06-03T00:00:00.000Z");
  });

  it("refuses advance() and set() on system clocks and rejects invalid durations", () => {
    const sys = new WitnessClock("system");
    expect(() => sys.advance({ seconds: 1 })).toThrow(/system clock/i);
    expect(() => sys.set(Date.now())).toThrow(/system clock/i);

    const manual = new WitnessClock("manual");
    expect(() => manual.advance(-1)).toThrow(RangeError);
    expect(() => manual.advance({ hours: -2 })).toThrow(RangeError);
    expect(() => manual.advance(Number.NaN)).toThrow(RangeError);
    expect(() => durationToMs(Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });
});

describe("EffectLedger TTL expiration semantics", () => {
  it("replays before exact TTL boundary and recommits duplicate effect at/after TTL", () => {
    const clock = new WitnessClock("manual", Date.UTC(2026, 0, 1, 0, 0, 0));
    const profile = resolveProviderProfile("resend-email");
    const ledger = new EffectLedger({ clock, profile });

    const req = {
      method: "POST",
      path: "/emails",
      idempotencyKey: "welcome/user-1",
      payload: { to: "a@example.com" },
      fault: "disconnect-after-commit" as const,
      statusCode: 200,
      failureStatusCode: 503,
    };

    const first = ledger.process(req);
    expect(first.outcome).toBe("disconnected-after-commit");
    expect(first.effect?.id).toBe("eff_001");

    // 1 ms before 24h boundary -> still deduplicated
    clock.advance(24 * 3_600_000 - 1);
    const beforeBoundary = ledger.process({ ...req, fault: "success" });
    expect(beforeBoundary.outcome).toBe("replayed");
    expect(beforeBoundary.effect?.id).toBe("eff_001");

    // Exact 24h boundary -> expired -> duplicate side effect committed!
    clock.advance(1);
    const atBoundary = ledger.process({ ...req, fault: "success" });
    expect(atBoundary.outcome).toBe("committed");
    expect(atBoundary.effect?.id).toBe("eff_002");
    expect(atBoundary.effect?.expiredPreviousEffectId).toBe("eff_001");
    expect(atBoundary.attempt.expiredPriorEffectId).toBe("eff_001");

    const snap = ledger.snapshot();
    expect(snap.effects).toHaveLength(2);
    expect(snap.expiredRecommits).toBe(1);

    // Subtle failure mode: key was 100% stable, yet a duplicate occurred.
    expect(() => assertStableKey(snap)).not.toThrow();
    expect(() => assertNoExpiredRecommits(snap)).toThrow(WitnessAssertionError);

    try {
      assertEffects(snap, 1);
      expect.unreachable("assertEffects(1) must fail after TTL expiry recommit");
    } catch (err) {
      expect(err).toBeInstanceOf(WitnessAssertionError);
      const msg = (err as Error).message;
      expect(msg).toContain("retention window expired");
      expect(msg).toContain("24h");
      expect(msg).toContain("replaces eff_001");
    }
  });

  it("allows disabling profile TTL explicitly with idempotencyTtlMs: null", () => {
    const clock = new WitnessClock("manual");
    const profile = resolveProviderProfile("resend-email");
    const ledger = new EffectLedger({ clock, profile, defaultTtlMs: null });

    const base = {
      method: "POST",
      path: "/emails",
      idempotencyKey: "forever-key",
      payload: { to: "b@example.com" },
      fault: "success" as const,
      statusCode: 200,
      failureStatusCode: 503,
    };

    ledger.process(base);
    clock.advance({ days: 30 });
    const second = ledger.process(base);
    expect(second.outcome).toBe("replayed");
    expect(ledger.snapshot().effects).toHaveLength(1);
    expect(ledger.snapshot().expiredRecommits).toBe(0);
  });
});
