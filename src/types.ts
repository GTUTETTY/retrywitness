export type FaultKind =
  | "success"
  | "fail-before-commit"
  | "disconnect-after-commit";

export type AttemptOutcome =
  | "committed"
  | "replayed"
  | "failed-before-commit"
  | "disconnected-after-commit"
  | "conflict"
  | "invalid-request";

export interface RouteOptions {
  /** HTTP header name carrying the idempotency key (default: "Idempotency-Key"). */
  idempotencyKey?: string;
  /** Fault applied to attempt 1 (shorthand for `faults: [fault]`). Subsequent attempts default to "success". */
  fault?: FaultKind;
  /** Explicit per-attempt fault sequence. Once exhausted, defaults to "success". */
  faults?: readonly FaultKind[];
  /** HTTP status code returned on success/replay (default: 201). */
  statusCode?: number;
  /** HTTP status code returned on fail-before-commit (default: 503). */
  failureStatusCode?: number;
  /** Optional static JSON response body or generator on commit. */
  responseBody?: Record<string, unknown> | ((effect: EffectRecord) => Record<string, unknown>);
}

export interface WitnessOptions {
  /** Maximum accepted request body size in bytes (default: 1 MiB). */
  maxBodyBytes?: number;
  /** Host to bind (default: "127.0.0.1"). */
  host?: string;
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
  readonly responseStatus: number | null;
  readonly timestamp: string;
}

export interface WitnessSnapshot {
  readonly attempts: readonly AttemptRecord[];
  readonly effects: readonly EffectRecord[];
  readonly conflicts: number;
  readonly disconnects: number;
}
