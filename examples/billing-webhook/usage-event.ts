export interface UsageBillingEvent {
  readonly eventId: string;
  readonly customerId: string;
  readonly meter: string;
  readonly units: number;
}

export interface UsageLedgerReceipt {
  readonly id: string;
  readonly status?: string;
}

export class BillingConflictError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "BillingConflictError";
  }
}

/**
 * Safe metered-billing / entitlement webhook processor.
 *
 * Handles:
 * - Lost HTTP responses after commit (`disconnect-after-commit`)
 * - Transient downstream outages (`503 fail-before-commit`)
 * - Concurrent duplicate webhook deliveries (`409 concurrent_idempotent_requests`)
 * - Fatal payload mismatches (`409 idempotency_key_conflict` / `invalid_idempotent_request`)
 */
export async function recordUsageEventSafe(
  billingApiUrl: string,
  event: UsageBillingEvent,
  options: { readonly maxAttempts?: number; readonly retryDelayMs?: number } = {},
): Promise<UsageLedgerReceipt> {
  const maxAttempts = options.maxAttempts ?? 4;
  const retryDelayMs = options.retryDelayMs ?? 15;
  const idempotencyKey = `usage:${event.customerId}:${event.eventId}`;
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const res = await fetch(`${billingApiUrl}/usage-events`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencyKey,
        },
        body: JSON.stringify(event),
      });

      if (res.status === 409) {
        const body = (await res.json()) as { error?: string; name?: string; message?: string };
        const code = body.error ?? body.name;
        if (code === "concurrent_idempotent_requests") {
          lastError = new Error(body.message ?? "concurrent_idempotent_requests");
          if (attempt < maxAttempts) {
            await new Promise((r) => setTimeout(r, retryDelayMs));
            continue;
          }
          throw lastError;
        }
        throw new BillingConflictError(body.message ?? "Usage event payload conflict");
      }

      if (res.status >= 500) {
        lastError = new Error(`Retryable HTTP ${res.status}`);
        if (attempt < maxAttempts) {
          continue;
        }
        throw lastError;
      }

      if (!res.ok) {
        throw new Error(`Non-retryable HTTP ${res.status}`);
      }

      return (await res.json()) as UsageLedgerReceipt;
    } catch (err) {
      if (err instanceof BillingConflictError) {
        throw err;
      }
      lastError = err;
    }
  }

  throw lastError ?? new Error("Usage event recording failed after retries");
}
