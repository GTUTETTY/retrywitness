#!/usr/bin/env node
import { createWitness, WitnessAssertionError } from "./index.js";
import { payBroken, paySafe } from "./demo-checkout.js";
import { formatExpiryDemo, runExpiryDemo } from "./demo-expiry.js";

interface ScenarioResult {
  readonly name: string;
  readonly worker: "unsafe" | "safe";
  readonly fault: string;
  readonly attempts: number;
  readonly effects: number;
  readonly passed: boolean;
  readonly diagnosis: string | null;
}

interface DemoReport {
  readonly tool: "retrywitness";
  readonly version: "0.1.1";
  readonly scenarios: readonly ScenarioResult[];
}

async function runDemo(asJson: boolean): Promise<number> {
  const scenarios: ScenarioResult[] = [];

  // 1. Unsafe worker on normal execution (passes conventional tests!)
  {
    const w = await createWitness();
    try {
      w.post("/charges", { idempotencyKey: "Idempotency-Key", fault: "success" });
      await payBroken(w.url, { orderId: "order-101", amount: 4900 });
      const snap = w.snapshot();
      scenarios.push({
        name: "Normal execution",
        worker: "unsafe",
        fault: "success",
        attempts: snap.attempts.length,
        effects: snap.effects.length,
        passed: snap.effects.length === 1,
        diagnosis: null,
      });
    } finally {
      await w.close();
    }
  }

  // 2. Unsafe worker on disconnect-after-commit (caught duplicate charge!)
  let brokenFailureMessage = "";
  {
    const w = await createWitness();
    try {
      w.post("/charges", {
        idempotencyKey: "Idempotency-Key",
        fault: "disconnect-after-commit",
      });
      await payBroken(w.url, { orderId: "order-123", amount: 10000 });
      const snap = w.snapshot();
      let passed = true;
      let diagnosis: string | null = null;
      try {
        w.assertAttempts(2);
        w.assertEffects(1);
        w.assertStableKey();
      } catch (err) {
        passed = false;
        if (err instanceof WitnessAssertionError) {
          brokenFailureMessage = err.message;
          const diagLine = err.message
            .split("\n")
            .find((l) => l.startsWith("Diagnosis: "));
          diagnosis = diagLine ? diagLine.slice("Diagnosis: ".length) : err.message;
        } else {
          diagnosis = String(err);
        }
      }
      scenarios.push({
        name: "Lost response after commit",
        worker: "unsafe",
        fault: "disconnect-after-commit",
        attempts: snap.attempts.length,
        effects: snap.effects.length,
        passed,
        diagnosis,
      });
    } finally {
      await w.close();
    }
  }

  // 3. Safe worker on disconnect-after-commit (replays committed charge cleanly!)
  {
    const w = await createWitness();
    try {
      w.post("/charges", {
        idempotencyKey: "Idempotency-Key",
        fault: "disconnect-after-commit",
      });
      await paySafe(w.url, { orderId: "order-123", amount: 10000 });
      w.assertAttempts(2);
      w.assertEffects(1);
      w.assertStableKey();
      const snap = w.snapshot();
      scenarios.push({
        name: "Lost response after commit",
        worker: "safe",
        fault: "disconnect-after-commit",
        attempts: snap.attempts.length,
        effects: snap.effects.length,
        passed: true,
        diagnosis: null,
      });
    } finally {
      await w.close();
    }
  }

  // 4. Safe worker independence across two distinct orders (prevents constant-key bug!)
  {
    const w = await createWitness();
    try {
      w.post("/charges", {
        idempotencyKey: "Idempotency-Key",
        faults: ["disconnect-after-commit", "success", "success"],
      });
      await paySafe(w.url, { orderId: "order-201", amount: 4900 });
      await paySafe(w.url, { orderId: "order-202", amount: 4900 });
      w.assertAttempts(3);
      w.assertEffects(2);
      w.assertOperationIdentities(["order-201", "order-201", "order-202"]);
      const snap = w.snapshot();
      scenarios.push({
        name: "Two distinct orders + retry",
        worker: "safe",
        fault: "disconnect-after-commit,success,success",
        attempts: snap.attempts.length,
        effects: snap.effects.length,
        passed: true,
        diagnosis: null,
      });
    } finally {
      await w.close();
    }
  }

  const report: DemoReport = {
    tool: "retrywitness",
    version: "0.1.1",
    scenarios,
  };

  if (asJson) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return 0;
  }

  const lines = [
    "RetryWitness v0.1.1 — Deterministic Retry Side-Effect Demo",
    "Local loopback HTTP server, zero external services.",
    "",
    "Scenario                         Worker   Attempts  Effects  Result",
    "-------------------------------------------------------------------",
    ...scenarios.map((s) => {
      const colName = s.name.padEnd(32);
      const colWorker = s.worker.padEnd(8);
      const colAtt = String(s.attempts).padEnd(9);
      const colEff = String(s.effects).padEnd(8);
      const resLabel = s.passed ? "PASS" : "FAIL (duplicate!)";
      return `${colName} ${colWorker} ${colAtt} ${colEff} ${resLabel}`;
    }),
    "",
    "Captured failure diagnostic (unsafe worker):",
    "-------------------------------------------------------------------",
    brokenFailureMessage,
    "-------------------------------------------------------------------",
    "Fix: bind Idempotency-Key to the logical orderId before the retry loop.",
  ];
  process.stdout.write(`${lines.join("\n")}\n`);
  return 0;
}

async function runExpiry(asJson: boolean): Promise<number> {
  const report = await runExpiryDemo();
  if (asJson) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return 0;
  }
  process.stdout.write(`${formatExpiryDemo(report)}\n`);
  return 0;
}

function printHelp(): void {
  const help = [
    "retrywitness — deterministic testing for retry-induced duplicate side effects",
    "",
    "Usage:",
    "  retrywitness demo [--json]         Run broken vs safe checkout retry demo locally",
    "  retrywitness demo expiry [--json]  Run Resend 24h idempotency TTL expiry demo (virtual clock)",
    "  retrywitness --version             Print version",
    "  retrywitness --help                Show this help",
  ].join("\n");
  process.stdout.write(`${help}\n`);
}

async function main(argv: readonly string[]): Promise<number> {
  const args = argv.slice(2);
  if (args.length === 0 || args.includes("--help") || args.includes("-h")) {
    printHelp();
    return 0;
  }
  if (args.includes("--version") || args.includes("-v")) {
    process.stdout.write("0.1.1\n");
    return 0;
  }
  const cmd = args[0];
  if (cmd === "demo") {
    const rest = args.slice(1);
    const asJson = rest.includes("--json");
    const positional = rest.filter((a) => a !== "--json");

    if (positional.length === 0) {
      return runDemo(asJson);
    }
    if (positional.length === 1 && positional[0] === "expiry") {
      return runExpiry(asJson);
    }
    process.stderr.write(`Unknown option(s) for demo: ${positional.join(", ")}\n`);
    return 2;
  }
  process.stderr.write(`Unknown command: ${cmd}\nRun 'retrywitness --help' for usage.\n`);
  return 2;
}

main(process.argv)
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err: unknown) => {
    process.stderr.write(`Fatal error: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 2;
  });
