import { randomUUID } from "node:crypto";
import { Context } from "@temporalio/activity";

export type KeyStrategy =
  | "random-uuid"
  | "attempt-scoped"
  | "workflow-run-activity"
  | "business-order";

export interface ChargeOrderInput {
  readonly paymentUrl: string;
  readonly orderId: string;
  readonly amountCents: number;
  readonly strategy: KeyStrategy;
}

export interface ChargeOrderResult {
  readonly effectId: string;
  readonly attempt: number;
  readonly runId: string;
}

function buildIdempotencyKey(input: ChargeOrderInput): string {
  const { info } = Context.current();
  const wfId = info.workflowExecution?.workflowId ?? "standalone";
  const runId = info.workflowExecution?.runId ?? "no-run";

  switch (input.strategy) {
    case "random-uuid":
      return randomUUID();
    case "attempt-scoped":
      return `${wfId}:${info.activityId}:attempt-${info.attempt}`;
    case "workflow-run-activity":
      return `${wfId}:${runId}:${info.activityId}`;
    case "business-order":
      return `charge:${input.orderId}`;
  }
}

export async function chargePayment(input: ChargeOrderInput): Promise<ChargeOrderResult> {
  const { info } = Context.current();
  const key = buildIdempotencyKey(input);

  const res = await fetch(`${input.paymentUrl}/charges`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": key,
      "X-RetryWitness-Operation": input.orderId,
    },
    body: JSON.stringify({
      orderId: input.orderId,
      amountCents: input.amountCents,
    }),
  });

  if (!res.ok) {
    throw new Error(`Payment API returned HTTP ${res.status}`);
  }

  const body = (await res.json()) as { id: string };
  return {
    effectId: body.id,
    attempt: info.attempt,
    runId: info.workflowExecution?.runId ?? "no-run",
  };
}
