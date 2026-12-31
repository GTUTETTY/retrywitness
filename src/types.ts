export type FaultKind =
  | "success"
  | "fail-before-commit"
  | "disconnect-after-commit"
  | "concurrent-conflict";

export type AttemptOutcome =
  | "committed"
  | "replayed"
  | "failed-before-commit"
  | "disconnected-after-commit"
  | "conflict"
  | "concurrent-conflict"
  | "invalid-request";

export type ClockMode = "system" | "manual";

export type ProviderProfileName = "resend-email";

export type DurationInput =
  | number
  | {
      readonly ms?: number;
      readonly milliseconds?: number;
      readonly seconds?: number;
      readonly minutes?: number;
      readonly hours?: number;
      readonly days?: number;
    };

export interface RouteOptions {
  /** HTTP header name carrying the idempotency key (default: profile header or "Idempotency-Key"). */
  idempotencyKey?: string;
  /** Fault applied to attempt 1 (shorthand for `faults: [fault]`). Subsequent attempts default to "success". */
  fault?: FaultKind;
  /** Explicit per-attempt fault sequence. Once exhausted, defaults to "success". */
  faults?: readonly FaultKind[];
  /** HTTP status code returned on success/replay (default: profile status or 201). */
  statusCode?: number;
  /** HTTP status code returned on fail-before-commit (default: 503). */
  failureStatusCode?: number;
  /** Per-route idempotency retention window in milliseconds (null disables expiry; overrides witness/profile TTL). */
  idempotencyTtlMs?: number | null;
  /** Optional processing delay in ms before commit, enabling real concurrent 409 lock conflict testing. */
  inFlightDelayMs?: number;
  /** Optional static JSON response body or generator on commit. */
  responseBody?: Record<string, unknown> | ((effect: EffectRecord) => Record<string, unknown>);
}

export interface WitnessOptions {
  /** Maximum accepted request body size in bytes (default: 1 MiB). */
  maxBodyBytes?: number;
  /** Host to bind (default: "127.0.0.1"). */
  host?: string;
  /** Documented provider profile (e.g. "resend-email" with 24h TTL and Resend 409 error semantics). */
  profile?: ProviderProfileName;
  /** Clock mode: "system" (default) or "manual" for deterministic virtual time via witness.clock.advance(). */
  clock?: ClockMode;
  /** Initial epoch timestamp in ms when clock === "manual" (default: 2026-01-01T00:00:00.000Z). */
  startTimeMs?: number;
  /** Default idempotency retention window in milliseconds (null disables expiry; overrides profile TTL). */
  idempotencyTtlMs?: number | null;
}

export interface EffectRecord {
  readonly id: string;
  readonly sequence: number;
  readonly method: string;
  readonly path: string;
  readonly keyAlias: string | null;
  readonly hasKey: boolean;
  readonly payloadHash: string;
  readonly responseStatus: number;
  readonly responseBody: Record<string, unknown>;
  readonly committedAt: string;
  readonly committedAtMs: number;
  readonly ttlMs: number | null;
  readonly expiresAt: string | null;
  readonly expiresAtMs: number | null;
  readonly expiredPreviousEffectId: string | null;
}

export interface AttemptRecord {
  readonly attemptNumber: number;
  readonly method: string;
  readonly path: string;
  readonly operationId: string | null;
  readonly keyAlias: string | null;
  readonly hasKey: boolean;
  readonly payloadHash: string | null;
  readonly fault: FaultKind | null;
  readonly outcome: AttemptOutcome;
  readonly effectId: string | null;
  readonly expiredPriorEffectId: string | null;
  readonly expiredPriorTtlMs: number | null;
  readonly responseStatus: number | null;
  readonly timestamp: string;
  readonly timestampMs: number;
}

export interface WitnessSnapshot {
  readonly profile: string | null;
  readonly clockMode: ClockMode;
  readonly startedAtMs: number;
  readonly idempotencyTtlMs: number | null;
  readonly attempts: readonly AttemptRecord[];
  readonly effects: readonly EffectRecord[];
  readonly conflicts: number;
  readonly concurrentConflicts: number;
  readonly disconnects: number;
  readonly expiredRecommits: number;
}
