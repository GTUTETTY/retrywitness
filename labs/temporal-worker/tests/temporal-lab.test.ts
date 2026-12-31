import { describe, expect, it } from "vitest";
import { runTemporalLab } from "../src/lab.js";

describe("RetryWitness + real Temporal Worker lab", () => {
  it(
    "catches per-attempt duplicates AND cross-workflow-run duplicates with a real Temporal Worker",
    async () => {
      const report = await runTemporalLab();

      expect(
        report.singleRun.map((r) => [r.strategy, r.attempts, r.charges, r.passed]),
      ).toEqual([
        ["random-uuid", 2, 2, false],
        ["attempt-scoped", 2, 2, false],
        ["workflow-run-activity", 2, 1, true],
        ["business-order", 2, 1, true],
      ]);

      expect(
        report.crossWorkflowRun.map((r) => [r.strategy, r.charges, r.passed]),
      ).toEqual([
        ["workflow-run-activity", 2, false],
        ["business-order", 1, true],
      ]);
    },
    60_000,
  );
});
