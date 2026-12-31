import { randomUUID } from "node:crypto";

export interface IncidentAlertEvent {
  readonly checkId: string;
  readonly incidentId: string;
  readonly transition: "degraded" | "failing" | "recovered";
  readonly region: string;
  readonly summary: string;
}

export interface AlertDispatchReceipt {
  readonly id: string;
  readonly status: string;
}

/**
 * Broken incident-alert dispatcher: generates a random Idempotency-Key per
 * HTTP attempt. When a paging/alerting webhook commits the page and the TCP
 * connection times out before the ACK arrives, the retry wakes the on-call
 * engineer twice for the same incident transition.
 */
export async function dispatchIncidentAlertBroken(
  alertApiUrl: string,
  event: IncidentAlertEvent,
  maxAttempts = 3,
): Promise<AlertDispatchReceipt> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const res = await fetch(`${alertApiUrl}/alerts`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": randomUUID(),
        },
        body: JSON.stringify(event),
      });
      if (res.status >= 500) {
        lastError = new Error(`Retryable HTTP ${res.status}`);
        continue;
      }
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      return (await res.json()) as AlertDispatchReceipt;
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError ?? new Error("Alert dispatch failed");
}

/**
 * Safe incident-alert dispatcher: binds the Idempotency-Key to
 * `(checkId, incidentId, transition)` before entering the retry loop.
 * Retries after lost responses replay the original alert without double-paging,
 * while a subsequent recovery or new incident still dispatches independently.
 */
export async function dispatchIncidentAlertSafe(
  alertApiUrl: string,
  event: IncidentAlertEvent,
  maxAttempts = 3,
): Promise<AlertDispatchReceipt> {
  const idempotencyKey = `alert:${event.checkId}:${event.incidentId}:${event.transition}`;
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const res = await fetch(`${alertApiUrl}/alerts`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencyKey,
        },
        body: JSON.stringify(event),
      });
      if (res.status >= 500) {
        lastError = new Error(`Retryable HTTP ${res.status}`);
        continue;
      }
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      return (await res.json()) as AlertDispatchReceipt;
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError ?? new Error("Alert dispatch failed");
}
