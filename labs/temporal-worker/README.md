# Real Temporal Worker + RetryWitness Lab

An isolated integration workspace (kept out of the zero-dependency `retrywitness` core package) that runs a **real Temporal local test server**, a **real Temporal Worker**, real Activity retry policies, and real loopback HTTP calls against `RetryWitness`.

## What It Proves

1. **Single Workflow Run (`disconnect-after-commit` on Activity Attempt 1):**
   - `Random UUID per attempt` → 2 attempts, **2 charges (FAIL)**
   - `Key based on attempt` (`workflowId:activityId:attempt`) → 2 attempts, **2 charges (FAIL)**
   - `Stable Activity identity` (`workflowId:runId:activityId`) → 2 attempts, **1 charge (PASS)**
   - `Stable business identity` (`charge:orderId`) → 2 attempts, **1 charge (PASS)**
2. **Same Business Order Across Two Separate Workflow Runs:**
   - `Workflow-run-scoped key` (`workflowId:runId:activityId`) → **2 charges (FAIL)** because `runId` changes across workflow runs
   - `Business-operation key` (`charge:orderId`) → **1 charge (PASS)** across both workflow runs

## Run Locally

```bash
# Build core retrywitness first
cd ../.. && npm run build

# Install and run the isolated Temporal lab
cd labs/temporal-worker
npm install
npm run demo
npm test
```
