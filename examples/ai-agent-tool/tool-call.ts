import { randomUUID } from "node:crypto";

export interface TicketPayload {
  readonly conversationId: string;
  readonly toolCallId: string;
  readonly subject: string;
  readonly priority: "low" | "normal" | "high";
}

export interface TicketResult {
  readonly id: string;
  readonly status: string;
}

/**
 * Broken AI agent tool executor: generates a random idempotency key per HTTP
 * retry. If the downstream ticketing API commits the ticket and the connection
 * drops before the response returns, the agent creates duplicate tickets.
 */
export async function invokeCreateTicketBroken(
  apiBaseUrl: string,
  payload: TicketPayload,
  maxAttempts = 3,
): Promise<TicketResult> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const res = await fetch(`${apiBaseUrl}/tickets`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": randomUUID(),
        },
        body: JSON.stringify(payload),
      });
      if (res.status >= 500) {
        lastError = new Error(`Retryable HTTP ${res.status}`);
        continue;
      }
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      return (await res.json()) as TicketResult;
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError ?? new Error("Tool call failed");
}

/**
 * Safe AI agent tool executor: derives a deterministic idempotency key from
 * `(conversationId, toolCallId)` so retries replay the original ticket while
 * distinct tool calls still create independent tickets.
 */
export async function invokeCreateTicketSafe(
  apiBaseUrl: string,
  payload: TicketPayload,
  maxAttempts = 3,
): Promise<TicketResult> {
  const stableKey = `tool:${payload.conversationId}:${payload.toolCallId}`;
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const res = await fetch(`${apiBaseUrl}/tickets`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": stableKey,
        },
        body: JSON.stringify(payload),
      });
      if (res.status >= 500) {
        lastError = new Error(`Retryable HTTP ${res.status}`);
        continue;
      }
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      return (await res.json()) as TicketResult;
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError ?? new Error("Tool call failed");
}
