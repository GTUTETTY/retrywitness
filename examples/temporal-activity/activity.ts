/**
 * Minimal Temporal-style Activity context interface matching
 * `Context.current().info` from `@temporalio/activity` without requiring a
 * Temporal server during unit tests.
 */
export interface ActivityContextInfo {
  readonly workflowExecution: {
    readonly workflowId: string;
    readonly runId: string;
  };
  readonly activityId: string;
  readonly attempt: number;
}

export interface SendInvoiceInput {
  readonly invoiceId: string;
  readonly customerEmail: string;
  readonly amountCents: number;
}

export interface InvoiceReceipt {
  readonly id: string;
  readonly status: string;
}

/**
 * Safe Activity pattern: derives the idempotency key from
 * `(workflowId, runId, activityId)` — NEVER from `attempt`!
 *
 * When a worker crashes or loses the HTTP response after the downstream API
 * commits the invoice, Temporal retries the Activity with `attempt = 2` while
 * keeping `workflowId`, `runId`, and `activityId` stable.
 */
export async function sendInvoiceActivity(
  apiBaseUrl: string,
  info: ActivityContextInfo,
  input: SendInvoiceInput,
): Promise<InvoiceReceipt> {
  const idempotencyKey = `${info.workflowExecution.workflowId}:${info.workflowExecution.runId}:${info.activityId}`;
  const res = await fetch(`${apiBaseUrl}/invoices`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": idempotencyKey,
    },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    throw new Error(`Invoice API returned HTTP ${res.status}`);
  }
  return (await res.json()) as InvoiceReceipt;
}
