import { createHash } from "node:crypto";
import { MAX_EPOCH_MS, WitnessClock } from "./clock.js";
import {
  GENERIC_PROFILE_DEFAULTS,
  type ProviderErrorSpec,
  type ProviderProfile,
} from "./profiles.js";
import type {
  AttemptOutcome,
  AttemptRecord,
  EffectRecord,
  FaultKind,
  WitnessSnapshot,
} from "./types.js";

export interface LedgerOptions {
  readonly clock?: WitnessClock;
  readonly profile?: ProviderProfile | null;
  readonly defaultTtlMs?: number | null;
}

export interface LedgerCommitInput {
  readonly method: string;
  readonly path: string;
  readonly idempotencyKey: string | null;
  readonly operationId?: string | null;
  readonly payload: unknown;
  readonly fault: FaultKind;
  readonly statusCode: number;
  readonly failureStatusCode: number;
  readonly idempotencyTtlMs?: number | null;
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

function normalizeRawKey(raw: string | null): string | null {
  if (raw === null) {
    return null;
  }
  const trimmed = raw.trim();
  return trimmed === "" ? null : trimmed;
}

function deepCloneRecord(obj: Record<string, unknown>): Record<string, unknown> {
  return structuredClone(obj);
}

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== "object") {
    return value;
  }
  Object.freeze(value);
  for (const v of Object.values(value as Record<string, unknown>)) {
    if (v !== null && typeof v === "object" && !Object.isFrozen(v)) {
      deepFreeze(v);
    }
  }
  return value;
}

export function validateTtlMs(ttlMs: number | null | undefined): number | null {
  if (ttlMs === undefined || ttlMs === null) {
    return null;
  }
  if (!Number.isFinite(ttlMs) || ttlMs < 0) {
    throw new RangeError(
      `idempotencyTtlMs must be a finite non-negative number of ms or null, received ${String(ttlMs)}.`,
    );
  }
  return ttlMs;
}

/**
 * Pure, transport-independent effect ledger.
 *
 * Enforces:
 * - Atomic lookup-and-commit per `(method, path, idempotencyKey)`
 * - Deterministic TTL expiration semantics driven by WitnessClock
 * - Payload conflict (409) & concurrent in-flight conflict (409) detection
 * - Deep-cloned immutable response bodies & snapshots
 * - Redaction-safe key aliasing (raw idempotency keys never appear in reports)
 */
export class EffectLedger {
  private readonly clock: WitnessClock;
  private readonly profile: ProviderProfile | null;
  private readonly defaultTtlMs: number | null;
  private readonly attempts: AttemptRecord[] = [];
  private readonly effects: EffectRecord[] = [];
  private readonly effectsByKey = new Map<string, EffectRecord>();
  private readonly keyAliases = new Map<string, string>();
  private conflicts = 0;
  private concurrentConflicts = 0;
  private disconnects = 0;
  private expiredRecommits = 0;

  public constructor(options: LedgerOptions = {}) {
    this.clock = options.clock ?? new WitnessClock("system");
    this.profile = options.profile ?? null;
    this.defaultTtlMs =
      options.defaultTtlMs !== undefined
        ? validateTtlMs(options.defaultTtlMs)
        : (this.profile?.idempotencyTtlMs ?? GENERIC_PROFILE_DEFAULTS.idempotencyTtlMs);
  }

  private get payloadConflictError(): ProviderErrorSpec {
    return this.profile?.payloadConflictError ?? GENERIC_PROFILE_DEFAULTS.payloadConflictError;
  }

  private get concurrentConflictError(): ProviderErrorSpec {
    return (
      this.profile?.concurrentConflictError ?? GENERIC_PROFILE_DEFAULTS.concurrentConflictError
    );
  }

  private get invalidKeyError(): ProviderErrorSpec {
    return this.profile?.invalidKeyError ?? GENERIC_PROFILE_DEFAULTS.invalidKeyError;
  }

  private get maxKeyLength(): number | null {
    return this.profile?.maxKeyLength ?? GENERIC_PROFILE_DEFAULTS.maxKeyLength;
  }

  public validateIdempotencyKey(idempotencyKey: string | null): ProviderErrorSpec | null {
    const rawKey = normalizeRawKey(idempotencyKey);
    if (this.maxKeyLength !== null && rawKey !== null && rawKey.length > this.maxKeyLength) {
      return this.invalidKeyError;
    }
    return null;
  }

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
    const nowMs = this.clock.nowMs();
    const rawKey = normalizeRawKey(idempotencyKey);
    const attempt: AttemptRecord = {
      attemptNumber: this.attempts.length + 1,
      method,
      path,
      operationId,
      keyAlias: this.aliasFor(rawKey),
      hasKey: rawKey !== null,
      payloadHash: null,
      fault: null,
      outcome: "invalid-request",
      effectId: null,
      expiredPriorEffectId: null,
      expiredPriorTtlMs: null,
      responseStatus: statusCode,
      timestamp: new Date(nowMs).toISOString(),
      timestampMs: nowMs,
    };
    this.attempts.push(attempt);
    return attempt;
  }

  public recordConcurrentConflict(
    method: string,
    path: string,
    idempotencyKey: string | null,
    payload: unknown,
    operationId: string | null = null,
    fault: FaultKind | null = null,
  ): LedgerCommitResult {
    const nowMs = this.clock.nowMs();
    const nowIso = new Date(nowMs).toISOString();
    const rawKey = normalizeRawKey(idempotencyKey);
    const errSpec = this.concurrentConflictError;
    this.concurrentConflicts += 1;

    const attempt: AttemptRecord = {
      attemptNumber: this.attempts.length + 1,
      method,
      path,
      operationId,
      keyAlias: this.aliasFor(rawKey),
      hasKey: rawKey !== null,
      payloadHash: canonicalHash(payload),
      fault,
      outcome: "concurrent-conflict",
      effectId: null,
      expiredPriorEffectId: null,
      expiredPriorTtlMs: null,
      responseStatus: errSpec.statusCode,
      timestamp: nowIso,
      timestampMs: nowMs,
    };
    this.attempts.push(attempt);

    return {
      attempt,
      effect: null,
      outcome: "concurrent-conflict",
      responseStatus: errSpec.statusCode,
      responseBody: deepCloneRecord(errSpec.body),
    };
  }

  public process(input: LedgerCommitInput): LedgerCommitResult {
    const nowMs = this.clock.nowMs();
    const nowIso = new Date(nowMs).toISOString();
    const rawKey = normalizeRawKey(input.idempotencyKey);
    const operationId = input.operationId ?? null;

    // 0. Provider key-length validation (e.g. Resend <= 256 chars)
    const keyErr = this.validateIdempotencyKey(rawKey);
    if (keyErr !== null) {
      const attempt = this.recordInvalidRequest(
        input.method,
        input.path,
        rawKey,
        keyErr.statusCode,
        operationId,
      );
      return {
        attempt,
        effect: null,
        outcome: "invalid-request",
        responseStatus: keyErr.statusCode,
        responseBody: deepCloneRecord(keyErr.body),
      };
    }

    // 1a. Deterministic concurrent-conflict fault: 409 in-flight lock collision, zero side effect
    if (input.fault === "concurrent-conflict") {
      return this.recordConcurrentConflict(
        input.method,
        input.path,
        rawKey,
        input.payload,
        operationId,
        input.fault,
      );
    }

    const attemptNumber = this.attempts.length + 1;
    const keyAlias = this.aliasFor(rawKey);
    const payloadHash = canonicalHash(input.payload);

    // 1b. Pre-commit failure: zero side effect recorded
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
        expiredPriorEffectId: null,
        expiredPriorTtlMs: null,
        responseStatus: input.failureStatusCode,
        timestamp: nowIso,
        timestampMs: nowMs,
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
    const existingRaw =
      compositeKey !== null ? this.effectsByKey.get(compositeKey) : undefined;

    let expiredPriorEffectId: string | null = null;
    let expiredPriorTtlMs: number | null = null;
    let existing = existingRaw;

    if (
      existingRaw !== undefined &&
      existingRaw.expiresAtMs !== null &&
      nowMs >= existingRaw.expiresAtMs
    ) {
      // Retention window has elapsed: provider no longer deduplicates this key.
      expiredPriorEffectId = existingRaw.id;
      expiredPriorTtlMs = existingRaw.ttlMs;
      existing = undefined;
    }

    if (existing !== undefined) {
      if (existing.payloadHash !== payloadHash) {
        const errSpec = this.payloadConflictError;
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
          expiredPriorEffectId: null,
          expiredPriorTtlMs: null,
          responseStatus: errSpec.statusCode,
          timestamp: nowIso,
          timestampMs: nowMs,
        };
        this.attempts.push(attempt);
        return {
          attempt,
          effect: existing,
          outcome: "conflict",
          responseStatus: errSpec.statusCode,
          responseBody: deepCloneRecord(errSpec.body),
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
        expiredPriorEffectId: null,
        expiredPriorTtlMs: null,
        responseStatus: isDisconnect ? null : existing.responseStatus,
        timestamp: nowIso,
        timestampMs: nowMs,
      };
      this.attempts.push(attempt);
      return {
        attempt,
        effect: existing,
        outcome,
        responseStatus: isDisconnect ? null : existing.responseStatus,
        responseBody: isDisconnect ? null : deepCloneRecord(existing.responseBody),
      };
    }

    // 3. Commit new side effect atomically
    const effectiveTtlMs =
      input.idempotencyTtlMs !== undefined
        ? validateTtlMs(input.idempotencyTtlMs)
        : this.defaultTtlMs;
    const rawExpiresAtMs = effectiveTtlMs !== null ? nowMs + effectiveTtlMs : null;
    const expiresAtMs =
      rawExpiresAtMs !== null ? Math.min(rawExpiresAtMs, MAX_EPOCH_MS) : null;
    const expiresAt = expiresAtMs !== null ? new Date(expiresAtMs).toISOString() : null;

    if (expiredPriorEffectId !== null) {
      this.expiredRecommits += 1;
    }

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
      committedAt: nowIso,
      committedAtMs: nowMs,
      ttlMs: effectiveTtlMs,
      expiresAt,
      expiresAtMs,
      expiredPreviousEffectId: expiredPriorEffectId,
    };

    const rawResolvedBody: Record<string, unknown> =
      typeof input.responseBody === "function"
        ? input.responseBody(baseEffect)
        : input.responseBody !== undefined
          ? input.responseBody
          : this.profile !== null
            ? this.profile.buildResponseBody(baseEffect)
            : { id: effectId, status: "committed" };

    const storedBody = deepFreeze(deepCloneRecord(rawResolvedBody));
    const effect: EffectRecord = Object.freeze({
      ...baseEffect,
      responseBody: storedBody,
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
      expiredPriorEffectId,
      expiredPriorTtlMs,
      responseStatus: isDisconnect ? null : input.statusCode,
      timestamp: nowIso,
      timestampMs: nowMs,
    };
    this.attempts.push(attempt);

    return {
      attempt,
      effect,
      outcome,
      responseStatus: isDisconnect ? null : input.statusCode,
      responseBody: isDisconnect ? null : deepCloneRecord(storedBody),
    };
  }

  public snapshot(): WitnessSnapshot {
    return Object.freeze({
      profile: this.profile?.version ?? null,
      clockMode: this.clock.mode,
      startedAtMs: this.clock.initialMs,
      idempotencyTtlMs: this.defaultTtlMs,
      attempts: Object.freeze(this.attempts.map((a) => Object.freeze({ ...a }))),
      effects: Object.freeze(
        this.effects.map((e) =>
          Object.freeze({
            ...e,
            responseBody: deepFreeze(deepCloneRecord(e.responseBody)),
          }),
        ),
      ),
      conflicts: this.conflicts,
      concurrentConflicts: this.concurrentConflicts,
      disconnects: this.disconnects,
      expiredRecommits: this.expiredRecommits,
    });
  }
}
