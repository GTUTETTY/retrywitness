import { formatDurationCompact } from "./clock.js";
import type { AttemptRecord, WitnessSnapshot } from "./types.js";

export class WitnessAssertionError extends Error {
  public readonly snapshot: WitnessSnapshot;

  public constructor(message: string, snapshot: WitnessSnapshot) {
    super(message);
    this.name = "WitnessAssertionError";
    this.snapshot = snapshot;
  }
}

function formatOutcome(attempt: AttemptRecord, fallbackTtlMs: number | null): string {
  const effectiveTtlMs =
    attempt.expiredPriorTtlMs !== null ? attempt.expiredPriorTtlMs : fallbackTtlMs;
  const expiryTag =
    attempt.expiredPriorEffectId !== null
      ? effectiveTtlMs !== null
        ? ` [prior key ${attempt.keyAlias ?? "?"} expired after ${formatDurationCompact(effectiveTtlMs)}; replaces ${attempt.expiredPriorEffectId}]`
        : ` [prior key ${attempt.keyAlias ?? "?"} expired; replaces ${attempt.expiredPriorEffectId}]`
      : "";

  switch (attempt.outcome) {
    case "committed":
      return `Effect committed (${attempt.effectId ?? "?"}) -> HTTP ${attempt.responseStatus ?? "?"}${expiryTag}`;
    case "replayed":
      return `Effect replayed (${attempt.effectId ?? "?"}) -> HTTP ${attempt.responseStatus ?? "?"}`;
    case "disconnected-after-commit":
      return `Effect committed (${attempt.effectId ?? "?"}) -> Connection closed before response${expiryTag}`;
    case "failed-before-commit":
      return `No effect committed -> HTTP ${attempt.responseStatus ?? "?"} (fail-before-commit)`;
    case "conflict":
      return `Rejected HTTP ${attempt.responseStatus ?? 409} -> Idempotency key reused with different payload`;
    case "concurrent-conflict":
      return `Rejected HTTP ${attempt.responseStatus ?? 409} -> Concurrent request already in progress for idempotency key`;
    case "invalid-request":
      return `Rejected HTTP ${attempt.responseStatus ?? "?"} (invalid request)`;
  }
}

export function formatTimeline(snapshot: WitnessSnapshot): string {
  if (snapshot.attempts.length === 0) {
    return "  (no requests reached RetryWitness)";
  }
  const showElapsed =
    snapshot.clockMode === "manual" ||
    snapshot.attempts.some((a) => a.expiredPriorEffectId !== null);
  const originMs = snapshot.attempts[0]?.timestampMs ?? snapshot.startedAtMs;

  return snapshot.attempts
    .map((a) => {
      const keyLabel = a.keyAlias !== null ? `key=${a.keyAlias}` : "key=<missing>";
      const opLabel = a.operationId !== null ? ` op=${a.operationId}` : "";
      const timeLabel = showElapsed
        ? `  t=+${formatDurationCompact(Math.max(0, a.timestampMs - originMs))}`
        : "";
      return [
        `  Attempt ${a.attemptNumber}  ${a.method} ${a.path}  ${keyLabel}${opLabel}${timeLabel}`,
        `             ${formatOutcome(a, snapshot.idempotencyTtlMs)}`,
      ].join("\n");
    })
    .join("\n\n");
}

function fail(
  headline: string,
  diagnosis: string,
  snapshot: WitnessSnapshot,
  extra?: string,
): never {
  const parts = [headline, "", formatTimeline(snapshot), "", `Diagnosis: ${diagnosis}`];
  if (extra) {
    parts.push("", extra);
  }
  throw new WitnessAssertionError(parts.join("\n"), snapshot);
}

export function assertAttempts(snapshot: WitnessSnapshot, expected: number): void {
  const actual = snapshot.attempts.length;
  if (actual !== expected) {
    const diagnosis =
      actual === 0
        ? "No HTTP request reached RetryWitness. Check that your client is pointed at witness.url."
        : actual < expected
          ? `Observed only ${actual} attempt(s). Your retry loop may not have retried after the injected fault.`
          : `Observed ${actual} attempt(s), exceeding expected retry count ${expected}.`;
    fail(
      `Expected ${expected} attempt(s), received ${actual}.`,
      diagnosis,
      snapshot,
    );
  }
}

function resolveExpiredTtlLabel(snapshot: WitnessSnapshot): string {
  const firstExpired = snapshot.attempts.find((a) => a.expiredPriorEffectId !== null);
  const ttlMs =
    firstExpired !== undefined && firstExpired.expiredPriorTtlMs !== null
      ? firstExpired.expiredPriorTtlMs
      : snapshot.idempotencyTtlMs;
  return ttlMs !== null ? ` (${formatDurationCompact(ttlMs)})` : "";
}

export function assertEffects(snapshot: WitnessSnapshot, expected: number): void {
  if (snapshot.attempts.length === 0 && expected > 0) {
    fail(
      `Expected ${expected} committed effect(s), received 0.`,
      "No HTTP request reached RetryWitness. Vacuous passes are rejected.",
      snapshot,
    );
  }
  const actual = snapshot.effects.length;
  if (actual !== expected) {
    const keyAliases = snapshot.attempts.map((a) => a.keyAlias ?? "<missing>");
    const uniqueNonMissing = new Set(
      snapshot.attempts.map((a) => a.keyAlias).filter((k) => k !== null),
    );
    let diagnosis: string;
    if (actual > expected) {
      if (snapshot.expiredRecommits > 0 && uniqueNonMissing.size <= expected) {
        const ttlLabel = resolveExpiredTtlLabel(snapshot);
        diagnosis = `Retry arrived after the provider's idempotency retention window expired${ttlLabel}, committing a duplicate side effect even though the idempotency key was reused.`;
      } else if (snapshot.attempts.some((a) => !a.hasKey)) {
        diagnosis =
          "Requests did not send an idempotency key, so retries committed duplicate effects.";
      } else if (uniqueNonMissing.size > expected) {
        diagnosis =
          "Idempotency key changed between attempts, causing duplicate side effects.";
      } else {
        diagnosis = "Multiple distinct effects were committed.";
      }
    } else {
      diagnosis =
        uniqueNonMissing.size < expected && snapshot.attempts.length >= expected
          ? "Distinct operations reused the same idempotency key and silently collapsed into one effect."
          : "Fewer effects were committed than expected; verify the operation actually completed.";
    }
    const extra =
      actual > expected && keyAliases.length >= 2
        ? `Key sequence: ${keyAliases.join(" -> ")}`
        : undefined;
    fail(
      `Expected ${expected} committed effect(s), received ${actual}.`,
      diagnosis,
      snapshot,
      extra,
    );
  }
}

export function assertNoExpiredRecommits(snapshot: WitnessSnapshot): void {
  if (snapshot.expiredRecommits > 0) {
    const ttlLabel = resolveExpiredTtlLabel(snapshot);
    fail(
      `Detected ${snapshot.expiredRecommits} duplicate commit(s) after idempotency key expiry.`,
      `Your retry horizon exceeds the provider's idempotency retention window${ttlLabel}. Bound retry duration below TTL or verify completion via a read/reconcile endpoint before retrying.`,
      snapshot,
    );
  }
}

export function assertStableKey(snapshot: WitnessSnapshot): void {
  if (snapshot.attempts.length === 0) {
    fail(
      "Expected a stable idempotency key across attempts, received 0 attempts.",
      "No HTTP request reached RetryWitness.",
      snapshot,
    );
  }
  const missing = snapshot.attempts.find((a) => !a.hasKey);
  if (missing !== undefined) {
    fail(
      `Attempt ${missing.attemptNumber} did not send an idempotency key.`,
      "Generate a stable idempotency key before the retry loop and attach it on every attempt.",
      snapshot,
    );
  }
  const first = snapshot.attempts[0]!;
  const changed = snapshot.attempts.find((a) => a.keyAlias !== first.keyAlias);
  if (changed !== undefined) {
    const seq = snapshot.attempts.map((a) => a.keyAlias ?? "<missing>").join(" -> ");
    const expectedSeq = snapshot.attempts.map(() => first.keyAlias!).join(" -> ");
    fail(
      `Idempotency key changed on attempt ${changed.attemptNumber}.`,
      "Idempotency key must remain identical across retries of the same logical operation.",
      snapshot,
      `Expected: ${expectedSeq}\nReceived: ${seq}`,
    );
  }
}

/**
 * Verifies BOTH retry stability within each logical operation AND key
 * independence across distinct logical operations.
 *
 * Catches the subtle bugs missed by effect counting alone (e.g. a constant key
 * across separate orders, or a retry of operation A accidentally reusing B's key).
 */
export function assertOperationIdentities(
  snapshot: WitnessSnapshot,
  operationIdsByAttempt: readonly string[],
): void {
  if (snapshot.attempts.length === 0) {
    fail(
      "Expected at least 1 attempt to verify operation identities, received 0.",
      "No HTTP request reached RetryWitness.",
      snapshot,
    );
  }
  if (operationIdsByAttempt.length !== snapshot.attempts.length) {
    fail(
      `Operation identity labels (${operationIdsByAttempt.length}) do not match attempt count (${snapshot.attempts.length}).`,
      "Provide one logical operation ID per recorded attempt.",
      snapshot,
    );
  }

  const keyByOp = new Map<string, string>();
  const opByKey = new Map<string, string>();

  for (let i = 0; i < snapshot.attempts.length; i += 1) {
    const attempt = snapshot.attempts[i]!;
    const opId = operationIdsByAttempt[i]!;
    if (!attempt.hasKey || attempt.keyAlias === null) {
      fail(
        `Attempt ${attempt.attemptNumber} (operation "${opId}") omitted the idempotency key.`,
        "Every attempt must carry an operation-scoped idempotency key.",
        snapshot,
      );
    }

    const expectedKeyForOp = keyByOp.get(opId);
    if (expectedKeyForOp === undefined) {
      keyByOp.set(opId, attempt.keyAlias);
    } else if (expectedKeyForOp !== attempt.keyAlias) {
      fail(
        `Operation "${opId}" changed idempotency key on attempt ${attempt.attemptNumber} (${expectedKeyForOp} -> ${attempt.keyAlias}).`,
        "Retries of the same logical operation must reuse the same idempotency key.",
        snapshot,
      );
    }

    const existingOpForKey = opByKey.get(attempt.keyAlias);
    if (existingOpForKey === undefined) {
      opByKey.set(attempt.keyAlias, opId);
    } else if (existingOpForKey !== opId) {
      fail(
        `Distinct operations "${existingOpForKey}" and "${opId}" shared idempotency key ${attempt.keyAlias} on attempt ${attempt.attemptNumber}.`,
        "Two independent logical operations must never reuse the same idempotency key (or one operation will be silently dropped).",
        snapshot,
      );
    }
  }
}
