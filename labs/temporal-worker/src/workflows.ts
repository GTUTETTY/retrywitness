import { proxyActivities } from "@temporalio/workflow";
import type * as activities from "./activities.js";
import type { ChargeOrderInput, ChargeOrderResult } from "./activities.js";

const { chargePayment } = proxyActivities<typeof activities>({
  startToCloseTimeout: "10 seconds",
  retry: {
    initialInterval: "25ms",
    backoffCoefficient: 1,
    maximumAttempts: 4,
  },
});

export async function checkoutWorkflow(input: ChargeOrderInput): Promise<ChargeOrderResult> {
  return chargePayment(input);
}
