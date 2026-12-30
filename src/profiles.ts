import type { EffectRecord, ProviderProfileName } from "./types.js";

export interface ProviderErrorSpec {
  readonly statusCode: number;
  readonly body: Record<string, unknown>;
}

export interface ProviderProfile {
  readonly name: ProviderProfileName;
  readonly version: string;
  readonly documentationUrl: string;
  readonly idempotencyHeader: string;
  readonly defaultStatusCode: number;
  readonly defaultFailureStatusCode: number;
  readonly idempotencyTtlMs: number | null;
  readonly maxKeyLength: number | null;
  readonly invalidKeyError: ProviderErrorSpec;
  readonly payloadConflictError: ProviderErrorSpec;
  readonly concurrentConflictError: ProviderErrorSpec;
  readonly buildResponseBody: (effect: EffectRecord) => Record<string, unknown>;
}

const HOURS_24_MS = 24 * 60 * 60 * 1_000;

export const GENERIC_PROFILE_DEFAULTS = Object.freeze({
  idempotencyHeader: "Idempotency-Key",
  defaultStatusCode: 201,
  defaultFailureStatusCode: 503,
  idempotencyTtlMs: null as number | null,
  maxKeyLength: null as number | null,
  invalidKeyError: {
    statusCode: 400,
    body: {
      error: "invalid_idempotency_key",
      message: "Idempotency key is invalid.",
    },
  },
  payloadConflictError: {
    statusCode: 409,
    body: {
      error: "idempotency_key_conflict",
      message: "Idempotency key was reused with a different request payload.",
    },
  },
  concurrentConflictError: {
    statusCode: 409,
    body: {
      error: "concurrent_idempotent_requests",
      message: "Another request with the same idempotency key is currently in progress.",
    },
  },
});

/**
 * Documented, versioned provider profiles.
 *
 * Profiles model documented HTTP idempotency semantics (retention window,
 * payload-mismatch 409s, concurrent in-flight 409s, and key-length validation)
 * for local deterministic testing. They are approximations of public API docs
 * and do not claim 100% behavioral parity with live third-party backends.
 */
const RESEND_EMAIL_PROFILE: ProviderProfile = Object.freeze({
  name: "resend-email",
  version: "resend-email@2026-12",
  documentationUrl: "https://resend.com/docs/dashboard/emails/idempotency-keys",
  idempotencyHeader: "Idempotency-Key",
  defaultStatusCode: 200,
  defaultFailureStatusCode: 503,
  idempotencyTtlMs: HOURS_24_MS,
  maxKeyLength: 256,
  invalidKeyError: Object.freeze({
    statusCode: 400,
    body: Object.freeze({
      statusCode: 400,
      name: "invalid_idempotency_key",
      message: "Idempotency key must be 256 characters or fewer.",
    }),
  }),
  payloadConflictError: Object.freeze({
    statusCode: 409,
    body: Object.freeze({
      statusCode: 409,
      name: "invalid_idempotent_request",
      message:
        "Idempotency key was already used with a different request payload. Use a new key or resend the original payload.",
    }),
  }),
  concurrentConflictError: Object.freeze({
    statusCode: 409,
    body: Object.freeze({
      statusCode: 409,
      name: "concurrent_idempotent_requests",
      message:
        "Another request with the same idempotency key is currently in progress. Retry shortly with the same key.",
    }),
  }),
  buildResponseBody: (effect: EffectRecord) => ({
    id: effect.id,
  }),
});

const PROFILES: Readonly<Record<ProviderProfileName, ProviderProfile>> = {
  "resend-email": RESEND_EMAIL_PROFILE,
};

export function resolveProviderProfile(name?: ProviderProfileName): ProviderProfile | null {
  if (name === undefined) {
    return null;
  }
  const profile = PROFILES[name];
  if (profile === undefined) {
    throw new Error(`Unknown RetryWitness provider profile: "${String(name)}".`);
  }
  return profile;
}

export function listProviderProfiles(): readonly ProviderProfile[] {
  return Object.values(PROFILES);
}
