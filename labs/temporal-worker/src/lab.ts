import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { createWitness } from "retrywitness";
import * as activities from "./activities.js";
import type { KeyStrategy } from "./activities.js";
import { checkoutWorkflow } from "./workflows.js";

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
export const WORKFLOWS_PATH = existsSync(resolve(THIS_DIR, "workflows.js"))
  ? resolve(THIS_DIR, "workflows.js")
  : resolve(THIS_DIR, "../dist/workflows.js");

export interface SingleRunScenarioResult {
  readonly strategy: KeyStrategy;
  readonly label: string;
  readonly attempts: number;
  readonly charges: number;
  readonly passed: boolean;
}

export interface CrossRunScenarioResult {
  readonly strategy: KeyStrategy;
  readonly label: string;
  readonly workflowRuns: number;
  readonly attempts: number;
  readonly charges: number;
  readonly passed: boolean;
}

export interface TemporalLabReport {
  readonly singleRun: readonly SingleRunScenarioResult[];
  readonly crossWorkflowRun: readonly CrossRunScenarioResult[];
}

export async function runTemporalLab(): Promise<TemporalLabReport> {
  const testEnv = await TestWorkflowEnvironment.createLocal();
  const taskQueue = "retrywitness-checkout-lab";

  try {
    const worker = await Worker.create({
      connection: testEnv.nativeConnection,
      namespace: testEnv.namespace,
      taskQueue,
      workflowsPath: WORKFLOWS_PATH,
      activities,
    });

    return await worker.runUntil(async () => {
      const singleSpecs: ReadonlyArray<{ strategy: KeyStrategy; label: string }> = [
        { strategy: "random-uuid", label: "Random UUID per attempt" },
        { strategy: "attempt-scoped", label: "Key based on attempt" },
        { strategy: "workflow-run-activity", label: "Stable Activity identity" },
        { strategy: "business-order", label: "Stable business identity" },
      ];

      const singleRun: SingleRunScenarioResult[] = [];
      for (const spec of singleSpecs) {
        const witness = await createWitness();
        try {
          witness.post("/charges", {
            idempotencyKey: "Idempotency-Key",
            fault: "disconnect-after-commit",
          });

          await testEnv.client.workflow.execute(checkoutWorkflow, {
            taskQueue,
            workflowId: `wf-single-${spec.strategy}-${Date.now()}`,
            args: [
              {
                paymentUrl: witness.url,
                orderId: `order-${spec.strategy}`,
                amountCents: 4900,
                strategy: spec.strategy,
              },
            ],
          });

          const snap = witness.snapshot();
          singleRun.push({
            strategy: spec.strategy,
            label: spec.label,
            attempts: snap.attempts.length,
            charges: snap.effects.length,
            passed: snap.effects.length === 1,
          });
        } finally {
          await witness.close();
        }
      }

      // Scenario 2: Same business order executed across TWO separate Temporal Workflow Runs
      // (e.g. operator restart, replay from upstream queue, or duplicate webhook trigger)
      const crossSpecs: ReadonlyArray<{ strategy: KeyStrategy; label: string }> = [
        { strategy: "workflow-run-activity", label: "Workflow-run-scoped key" },
        { strategy: "business-order", label: "Business-operation key" },
      ];

      const crossWorkflowRun: CrossRunScenarioResult[] = [];
      for (const spec of crossSpecs) {
        const witness = await createWitness();
        try {
          witness.post("/charges", {
            idempotencyKey: "Idempotency-Key",
            faults: ["disconnect-after-commit", "success", "success"],
          });

          const orderId = `order-cross-${spec.strategy}`;

          await testEnv.client.workflow.execute(checkoutWorkflow, {
            taskQueue,
            workflowId: `wf-cross-run1-${spec.strategy}-${Date.now()}`,
            args: [
              {
                paymentUrl: witness.url,
                orderId,
                amountCents: 9900,
                strategy: spec.strategy,
              },
            ],
          });

          await testEnv.client.workflow.execute(checkoutWorkflow, {
            taskQueue,
            workflowId: `wf-cross-run2-${spec.strategy}-${Date.now()}`,
            args: [
              {
                paymentUrl: witness.url,
                orderId,
                amountCents: 9900,
                strategy: spec.strategy,
              },
            ],
          });

          const snap = witness.snapshot();
          crossWorkflowRun.push({
            strategy: spec.strategy,
            label: spec.label,
            workflowRuns: 2,
            attempts: snap.attempts.length,
            charges: snap.effects.length,
            passed: snap.effects.length === 1,
          });
        } finally {
          await witness.close();
        }
      }

      return { singleRun, crossWorkflowRun };
    });
  } finally {
    await testEnv.teardown();
  }
}
