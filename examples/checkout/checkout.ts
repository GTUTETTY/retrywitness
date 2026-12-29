import { randomUUID } from "node:crypto";

export interface CheckoutOrder {
  readonly orderId: string;
  readonly amount: number;
}

export interface ChargeResponse {
  readonly id: string;
  readonly status: string;
}

/**
 * Intentionally broken checkout: generates a fresh idempotency key INSIDE the
 * retry loop. If the payment provider commits and the socket drops before the
 * HTTP response arrives, attempt 2 creates a second charge.
 */
export async function payBroken(
  paymentUrl: string,
  order: CheckoutOrder,
  maxAttempts = 3,
): Promise<ChargeResponse> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const res = await fetch(`${paymentUrl}/charges`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": randomUUID(), // BUG: fresh key on every retry!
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
      return (await res.json()) as ChargeResponse;
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError ?? new Error("Checkout failed after retries");
}

/**
 * Fixed checkout: binds the idempotency key to the logical operation BEFORE
 * entering the retry loop. Retries replay the first committed charge cleanly,
 * while separate orders receive distinct keys.
 */
export async function paySafe(
  paymentUrl: string,
  order: CheckoutOrder,
  maxAttempts = 3,
): Promise<ChargeResponse> {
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
      return (await res.json()) as ChargeResponse;
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError ?? new Error("Checkout failed after retries");
}
