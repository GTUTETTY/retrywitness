import { createHash } from "node:crypto";
import type {
  AttemptOutcome,
  AttemptRecord,
  EffectRecord,
  FaultKind,
  WitnessSnapshot,
} from "./types.js";

export interface LedgerCommitInput {
  readonly method: string;
  readonly path: string;
  readonly idempotencyKey: string | null;
  readonly operationId?: string | null;
  readonly payload: unknown;
  readonly fault: FaultKind;
  readonly statusCode: number;
  readonly failureStatusCode: number;
  readonly responseBody?:
    | Record<string, unknown>
    | ((effect: EffectRecord) => Record<string, unknown>);
}

export interface LedgerCommitResult {
  readonly attempt: AttemptRecord;
  readonly effect: EffectRecord | null;
  readonly outcome: AttemptOutcome;
  readonly responseStatus: number | null;
  readonly responseBody: Record<string, unknown> | null;
}

/**
 * Deterministic canonical JSON hash so semantically equal JSON objects with
 * different property orders produce the same payload fingerprint.
 */
export function canonicalHash(value: unknown): string {
  const normalized = canonicalize(value);
  return createHash("sha256").update(normalized).digest("hex").slice(0, 16);
}

function canonicalize(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "undefined";
  }
  if (Array.isArray(value)) {
    return "[" + value.map(canonicalize).join(",") + "]";
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return (
    "{" +
    keys
      .map((k) => `${JSON.stringify(k)}:${canonicalize(obj[k])}`)
      .join(",") +
    "}"
  );
}

function indexToAlias(index: number): string {
  let n = index;
  let out = "";
  do {
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return out;
}

/**
 * Pure, transport-independent effect ledger.
 *
 * Enforces:
 * - Atomic lookup-and-commit per `(method, path, idempotencyKey)`
 * - Payload conflict detection when a key is reused with different data
 * - Redaction-safe key aliasing (raw idempotency keys never appear in reports)
 * - Immutable snapshots for post-run assertions
 */
export class EffectLedger {
  private readonly attempts: AttemptRecord[] = [];
  private readonly effects: EffectRecord[] = [];
  private readonly effectsByKey = new Map<string, EffectRecord>();
  private readonly keyAliases = new Map<string, string>();
  private conflicts = 0;
  private disconnects = 0;

  private aliasFor(rawKey: string | null): string | null {
    if (rawKey === null) {
      return null;
    }
    const existing = this.keyAliases.get(rawKey);
    if (existing !== undefined) {
      return existing;
    }
    const next = indexToAlias(this.keyAliases.size);
    this.keyAliases.set(rawKey, next);
    return next;
  }

  public recordInvalidRequest(
    method: string,
    path: string,
    idempotencyKey: string | null,
    statusCode: number,
    operationId: string | null = null,
  ): AttemptRecord {
    const attempt: AttemptRecord = {
      attemptNumber: this.attempts.length + 1,
      method,
      path,
      operationId,
      keyAlias: this.aliasFor(idempotencyKey),
      hasKey: idempotencyKey !== null,
      payloadHash: null,
      fault: null,
      outcome: "invalid-request",
      effectId: null,
      responseStatus: statusCode,
      timestamp: new Date().toISOString(),
    };
    this.attempts.push(attempt);
    return attempt;
  }

  public process(input: LedgerCommitInput): LedgerCommitResult {
    const now = new Date().toISOString();
    const attemptNumber = this.attempts.length + 1;
    const rawKey =
      input.idempotencyKey !== null && input.idempotencyKey.trim() !== ""
        ? input.idempotencyKey.trim()
        : null;
    const keyAlias = this.aliasFor(rawKey);
    const payloadHash = canonicalHash(input.payload);
    const operationId = input.operationId ?? null;

    // 1. Pre-commit failure: zero side effect recorded
    if (input.fault === "fail-before-commit") {
      const attempt: AttemptRecord = {
        attemptNumber,
        method: input.method,
        path: input.path,
        operationId,
        keyAlias,
        hasKey: rawKey !== null,
        payloadHash,
        fault: input.fault,
        outcome: "failed-before-commit",
        effectId: null,
        responseStatus: input.failureStatusCode,
        timestamp: now,
      };
      this.attempts.push(attempt);
      return {
        attempt,
        effect: null,
        outcome: "failed-before-commit",
        responseStatus: input.failureStatusCode,
        responseBody: { error: "service_unavailable", retryable: true },
      };
    }

    // 2. Idempotency lookup (atomic within single-threaded JS event loop)
    const compositeKey =
      rawKey !== null ? `${input.method}\0${input.path}\0${rawKey}` : null;
    const existing =
      compositeKey !== null ? this.effectsByKey.get(compositeKey) : undefined;

    if (existing !== undefined) {
      if (existing.payloadHash !== payloadHash) {
        this.conflicts += 1;
        const attempt: AttemptRecord = {
          attemptNumber,
          method: input.method,
          path: input.path,
          operationId,
          keyAlias,
          hasKey: true,
          payloadHash,
          fault: input.fault,
          outcome: "conflict",
          effectId: existing.id,
          responseStatus: 409,
          timestamp: now,
        };
        this.attempts.push(attempt);
        return {
          attempt,
          effect: existing,
          outcome: "conflict",
          responseStatus: 409,
          responseBody: {
            error: "idempotency_key_conflict",
            message: "Idempotency key was reused with a different request payload.",
          },
        };
      }

      const isDisconnect = input.fault === "disconnect-after-commit";
      if (isDisconnect) {
        this.disconnects += 1;
      }
      const outcome: AttemptOutcome = isDisconnect
        ? "disconnected-after-commit"
        : "replayed";
      const attempt: AttemptRecord = {
        attemptNumber,
        method: input.method,
        path: input.path,
        operationId,
        keyAlias,
        hasKey: true,
        payloadHash,
        fault: input.fault,
        outcome,
        effectId: existing.id,
        responseStatus: isDisconnect ? null : existing.responseStatus,
        timestamp: now,
      };
      this.attempts.push(attempt);
      return {
        attempt,
        effect: existing,
        outcome,
        responseStatus: isDisconnect ? null : existing.responseStatus,
        responseBody: isDisconnect ? null : { ...existing.responseBody },
      };
    }

    // 3. Commit new side effect atomically
    const seq = this.effects.length + 1;
    const effectId = `eff_${String(seq).padStart(3, "0")}`;
    const baseEffect: EffectRecord = {
      id: effectId,
      sequence: seq,
      method: input.method,
      path: input.path,
      keyAlias,
      hasKey: rawKey !== null,
      payloadHash,
      responseStatus: input.statusCode,
      responseBody: {},
      committedAt: now,
    };
    const resolvedBody: Record<string, unknown> =
      typeof input.responseBody === "function"
        ? input.responseBody(baseEffect)
        : input.responseBody !== undefined
          ? { ...input.responseBody }
          : { id: effectId, status: "committed" };

    const effect: EffectRecord = Object.freeze({
      ...baseEffect,
      responseBody: Object.freeze({ ...resolvedBody }),
    });

    this.effects.push(effect);
    if (compositeKey !== null) {
      this.effectsByKey.set(compositeKey, effect);
    }

    const isDisconnect = input.fault === "disconnect-after-commit";
    if (isDisconnect) {
      this.disconnects += 1;
    }
    const outcome: AttemptOutcome = isDisconnect
      ? "disconnected-after-commit"
      : "committed";
    const attempt: AttemptRecord = {
      attemptNumber,
      method: input.method,
      path: input.path,
      operationId,
      keyAlias,
      hasKey: rawKey !== null,
      payloadHash,
      fault: input.fault,
      outcome,
      effectId: effect.id,
      responseStatus: isDisconnect ? null : input.statusCode,
      timestamp: now,
    };
    this.attempts.push(attempt);

    return {
      attempt,
      effect,
      outcome,
      responseStatus: isDisconnect ? null : input.statusCode,
      responseBody: isDisconnect ? null : { ...resolvedBody },
    };
  }

  public snapshot(): WitnessSnapshot {
    return Object.freeze({
      attempts: Object.freeze(this.attempts.map((a) => Object.freeze({ ...a }))),
      effects: Object.freeze(this.effects.map((e) => Object.freeze({ ...e }))),
      conflicts: this.conflicts,
      disconnects: this.disconnects,
    });
  }
}
