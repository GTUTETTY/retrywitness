import { randomUUID } from "node:crypto";

export interface DemoOrder {
  readonly orderId: string;
  readonly amount: number;
}

export interface DemoChargeResponse {
  readonly id: string;
  readonly status: string;
}

/**
 * Intentionally broken checkout: generates a fresh idempotency key inside the
 * retry loop so a lost response after commit causes a duplicate charge.
 */
export async function payBroken(
  paymentUrl: string,
  order: DemoOrder,
  maxAttempts = 3,
): Promise<DemoChargeResponse> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const res = await fetch(`${paymentUrl}/charges`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": randomUUID(),
        },
        body: JSON.stringify(order),
      });
      if (res.status >= 500) {
        lastError = new Error(`HTTP ${res.status}`);
        continue;
      }
      if (!res.ok) {
        throw new Error(`Non-retryable HTTP ${res.status}`);
      }
      return (await res.json()) as DemoChargeResponse;
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError ?? new Error("Checkout failed after retries");
}

/**
 * Fixed checkout: binds the idempotency key to the logical orderId before
 * entering the retry loop.
 */
export async function paySafe(
  paymentUrl: string,
  order: DemoOrder,
  maxAttempts = 3,
): Promise<DemoChargeResponse> {
  const idempotencyKey = `charge:${order.orderId}`;
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const res = await fetch(`${paymentUrl}/charges`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencyKey,
        },
        body: JSON.stringify(order),
      });
      if (res.status >= 500) {
        lastError = new Error(`HTTP ${res.status}`);
        continue;
      }
      if (!res.ok) {
        throw new Error(`Non-retryable HTTP ${res.status}`);
      }
      return (await res.json()) as DemoChargeResponse;
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError ?? new Error("Checkout failed after retries");
}
