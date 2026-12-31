import { createWitness, WitnessAssertionError } from "./index.js";

export interface ExpiryCaseResult {
  readonly label: string;
  readonly retryAfter: string;
  readonly retryAfterMs: number;
  readonly attempts: number;
  readonly effects: number;
  readonly passed: boolean;
  readonly diagnosis: string | null;
}

export interface ExpiryDemoReport {
  readonly tool: "retrywitness";
  readonly version: "0.1.1";
  readonly scenario: "expiry";
  readonly profile: "resend-email@2026-12";
  readonly ttlHours: 24;
  readonly cases: readonly ExpiryCaseResult[];
  readonly failureDiagnostic: string;
}

async function sendWelcomeEmailOnce(
  baseUrl: string,
  userId: string,
): Promise<{ status: number; body: Record<string, unknown> } | null> {
  try {
    const res = await fetch(`${baseUrl}/emails`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": `welcome-email/${userId}`,
      },
      body: JSON.stringify({
        from: "onboarding@example.com",
        to: `${userId}@example.com`,
        subject: "Welcome",
      }),
    });
    const body = (await res.json()) as Record<string, unknown>;
    return { status: res.status, body };
  } catch {
    return null;
  }
}

export async function runExpiryDemo(): Promise<ExpiryDemoReport> {
  const specs: ReadonlyArray<{
    readonly label: string;
    readonly retryAfter: string;
    readonly advance: { readonly seconds?: number; readonly hours?: number };
    readonly retryAfterMs: number;
  }> = [
    {
      label: "Retry after  1 second",
      retryAfter: "1s",
      advance: { seconds: 1 },
      retryAfterMs: 1_000,
    },
    {
      label: "Retry after 23 hours",
      retryAfter: "23h",
      advance: { hours: 23 },
      retryAfterMs: 23 * 3_600_000,
    },
    {
      label: "Retry after 25 hours",
      retryAfter: "25h",
      advance: { hours: 25 },
      retryAfterMs: 25 * 3_600_000,
    },
  ];

  const cases: ExpiryCaseResult[] = [];
  let failureDiagnostic = "";

  for (const spec of specs) {
    const witness = await createWitness({
      profile: "resend-email",
      clock: "manual",
    });

    try {
      witness.post("/emails", {
        fault: "disconnect-after-commit",
      });

      // Attempt 1 commits the email, then the TCP connection drops before the HTTP 200 arrives.
      await sendWelcomeEmailOnce(witness.url, "user-123");

      // Advance virtual clock deterministically (no sleeping).
      witness.clock.advance(spec.advance);

      // Attempt 2 retries with the exact same Idempotency-Key and exact same payload.
      await sendWelcomeEmailOnce(witness.url, "user-123");

      const snap = witness.snapshot();
      let passed = true;
      let diagnosis: string | null = null;

      try {
        witness.assertAttempts(2);
        witness.assertStableKey();
        witness.assertEffects(1);
      } catch (err) {
        passed = false;
        if (err instanceof WitnessAssertionError) {
          failureDiagnostic = err.message;
          const diagLine = err.message
            .split("\n")
            .find((l) => l.startsWith("Diagnosis: "));
          diagnosis = diagLine ? diagLine.slice("Diagnosis: ".length) : err.message;
        } else {
          diagnosis = String(err);
        }
      }

      cases.push({
        label: spec.label,
        retryAfter: spec.retryAfter,
        retryAfterMs: spec.retryAfterMs,
        attempts: snap.attempts.length,
        effects: snap.effects.length,
        passed,
        diagnosis,
      });
    } finally {
      await witness.close();
    }
  }

  return {
    tool: "retrywitness",
    version: "0.1.1",
    scenario: "expiry",
    profile: "resend-email@2026-12",
    ttlHours: 24,
    cases,
    failureDiagnostic,
  };
}

export function formatExpiryDemo(report: ExpiryDemoReport): string {
  const lines = [
    "RetryWitness v0.1.1 — Idempotency TTL Expiry Demo (profile: resend-email, 24h TTL)",
    "Local loopback HTTP server + manual virtual clock, zero sleeps.",
    "",
    "Same logical operation. Same idempotency key. Same payload.",
    "",
    "Retry Delay              Attempts  Emails  Result",
    "-------------------------------------------------------------------",
    ...report.cases.map((c) => {
      const colLabel = c.label.padEnd(24);
      const colAtt = String(c.attempts).padEnd(9);
      const colEff = `${c.effects} ${c.effects === 1 ? "email" : "emails"}`.padEnd(8);
      const resLabel = c.passed ? "PASS" : "FAIL (TTL expired!)";
      return `${colLabel} ${colAtt} ${colEff} ${resLabel}`;
    }),
    "",
    "Captured failure diagnostic (25h retry):",
    "-------------------------------------------------------------------",
    report.failureDiagnostic,
    "-------------------------------------------------------------------",
    "Fix: cap retry/DLQ replay horizon below the provider's 24h TTL, or reconcile before retrying.",
  ];
  return lines.join("\n");
}
