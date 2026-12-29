import { performance } from "node:perf_hooks";
import os from "node:os";
import { createWitness, EffectLedger } from "../dist/index.js";

async function runBench() {
  console.log("RetryWitness Reproducible Benchmark");
  console.log(
    `Runtime : Node ${process.version} (${os.platform()} ${os.arch()}, ${os.cpus().length} vCPUs)`,
  );
  console.log("");

  // 1. In-memory ledger throughput (10,000 commits + replays)
  const ledger = new EffectLedger();
  const ledgerN = 10_000;
  const tLedger0 = performance.now();
  for (let i = 0; i < ledgerN; i += 1) {
    ledger.process({
      method: "POST",
      path: "/charges",
      idempotencyKey: `key-${i % 2000}`,
      payload: { idx: i % 2000, amount: 100 },
      fault: "success",
      statusCode: 201,
      failureStatusCode: 503,
    });
  }
  const ledgerMs = performance.now() - tLedger0;
  const ledgerOpsSec = Math.round((ledgerN / ledgerMs) * 1000);
  console.log(
    `1. Ledger (10,000 commit/replay ops)  : ${ledgerMs.toFixed(1)} ms (${ledgerOpsSec.toLocaleString("en-US")} ops/s)`,
  );

  // 2. Witness startup + shutdown lifecycle (50 cycles)
  const cycles = 50;
  const tStart0 = performance.now();
  for (let i = 0; i < cycles; i += 1) {
    const w = await createWitness();
    try {
      w.post("/health");
    } finally {
      await w.close();
    }
  }
  const cycleMs = performance.now() - tStart0;
  console.log(
    `2. Witness create+close (${cycles} cycles)  : ${cycleMs.toFixed(1)} ms (${(cycleMs / cycles).toFixed(2)} ms/cycle)`,
  );

  // 3. Concurrent HTTP deduplication (100 simultaneous requests -> 1 effect)
  const w = await createWitness();
  try {
    w.post("/charges");
    const tConc0 = performance.now();
    const statuses = await Promise.all(
      Array.from({ length: 100 }, () =>
        fetch(`${w.url}/charges`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": "bench-concurrent-1",
          },
          body: JSON.stringify({ orderId: "bench-1", amount: 500 }),
        }).then((r) => r.status),
      ),
    );
    const concMs = performance.now() - tConc0;
    const all201 = statuses.every((s) => s === 201);
    w.assertAttempts(100);
    w.assertEffects(1);
    console.log(
      `3. 100 concurrent HTTP dedup requests : ${concMs.toFixed(1)} ms (all201=${all201}, effects=1)`,
    );
  } finally {
    await w.close();
  }
}

runBench().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
