import { runTemporalLab } from "./lab.js";

async function main(): Promise<void> {
  const report = await runTemporalLab();

  const lines = [
    "RetryWitness + Real Temporal Worker Integration Lab",
    "Real Temporal Worker · Real Activity Retry · Real HTTP Transport",
    "",
    "1) Single Workflow Run — disconnect-after-commit on Activity Attempt 1",
    "Strategy                    Attempts   Charges   Result",
    "-------------------------------------------------------",
    ...report.singleRun.map(
      (r) =>
        `${r.label.padEnd(28)}${String(r.attempts).padEnd(11)}${String(r.charges).padEnd(10)}${r.passed ? "PASS" : "FAIL (duplicate!)"}`,
    ),
    "",
    "2) Same Business Order Across Two Separate Workflow Runs",
    "Strategy                    Runs  Attempts  Charges  Result",
    "-----------------------------------------------------------",
    ...report.crossWorkflowRun.map(
      (r) =>
        `${r.label.padEnd(28)}${String(r.workflowRuns).padEnd(6)}${String(r.attempts).padEnd(10)}${String(r.charges).padEnd(9)}${r.passed ? "PASS" : "FAIL (duplicate!)"}`,
    ),
  ];

  process.stdout.write(`${lines.join("\n")}\n`);
}

main().catch((err: unknown) => {
  process.stderr.write(`Temporal lab failed: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`);
  process.exitCode = 1;
});
