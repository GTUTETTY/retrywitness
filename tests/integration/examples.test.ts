import { describe, expect, it } from "vitest";
import { createWitness, WitnessAssertionError } from "../../src/index.js";
import {
  dispatchIncidentAlertBroken,
  dispatchIncidentAlertSafe,
} from "../../examples/incident-alert/alert-dispatch.js";
import {
  BillingConflictError,
  recordUsageEventSafe,
} from "../../examples/billing-webhook/usage-event.js";

describe("Real-world alerting & metered-billing examples", () => {
  it("catches duplicate on-call alert pages on broken dispatcher and verifies transition independence on safe dispatcher", async () => {
    const brokenWitness = await createWitness();
    try {
      brokenWitness.post("/alerts", { fault: "disconnect-after-commit" });
      await dispatchIncidentAlertBroken(brokenWitness.url, {
        checkId: "chk_api_health",
        incidentId: "inc_901",
        transition: "failing",
        region: "eu-central-1",
        summary: "API p99 latency > 2000ms",
      });
      brokenWitness.assertAttempts(2);
      expect(() => brokenWitness.assertEffects(1)).toThrow(WitnessAssertionError);
      expect(() => brokenWitness.assertStableKey()).toThrow(WitnessAssertionError);
    } finally {
      await brokenWitness.close();
    }

    const safeWitness = await createWitness();
    try {
      safeWitness.post("/alerts", {
        faults: ["disconnect-after-commit", "success", "success"],
      });

      const failingReceipt = await dispatchIncidentAlertSafe(safeWitness.url, {
        checkId: "chk_api_health",
        incidentId: "inc_901",
        transition: "failing",
        region: "eu-central-1",
        summary: "API p99 latency > 2000ms",
      });
      const recoveredReceipt = await dispatchIncidentAlertSafe(safeWitness.url, {
        checkId: "chk_api_health",
        incidentId: "inc_901",
        transition: "recovered",
        region: "eu-central-1",
        summary: "API recovered",
      });

      expect(failingReceipt.id).toBe("eff_001");
      expect(recoveredReceipt.id).toBe("eff_002");
      safeWitness.assertAttempts(3);
      safeWitness.assertEffects(2);
      safeWitness.assertOperationIdentities([
        "inc_901:failing",
        "inc_901:failing",
        "inc_901:recovered",
      ]);
    } finally {
      await safeWitness.close();
    }
  });

  it("reconciles concurrent duplicate metered-billing webhook deliveries to exactly 1 billed effect and aborts on payload mismatch", async () => {
    const witness = await createWitness();
    try {
      witness.post("/usage-events", { inFlightDelayMs: 40 });

      const event = {
        eventId: "evt_usage_77",
        customerId: "cust_42",
        meter: "api_calls",
        units: 250,
      };

      // Two webhook workers deliver the exact same usage event concurrently.
      // Worker 2 hits 409 concurrent_idempotent_requests, backs off, and replays eff_001.
      const [r1, r2] = await Promise.all([
        recordUsageEventSafe(witness.url, event, { retryDelayMs: 50 }),
        recordUsageEventSafe(witness.url, event, { retryDelayMs: 50 }),
      ]);

      expect(r1.id).toBe("eff_001");
      expect(r2.id).toBe("eff_001");
      witness.assertEffects(1);
      expect(witness.snapshot().concurrentConflicts).toBe(1);

      // Reusing the same eventId with a different unit count must abort immediately (no retry loop).
      await expect(
        recordUsageEventSafe(witness.url, { ...event, units: 999 }),
      ).rejects.toThrow(BillingConflictError);
      witness.assertEffects(1);
      expect(witness.snapshot().conflicts).toBe(1);
    } finally {
      await witness.close();
    }
  });
});
