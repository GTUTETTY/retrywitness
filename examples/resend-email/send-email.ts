export interface WelcomeEmailRequest {
  readonly userId: string;
  readonly to: string;
  readonly subject: string;
}

export interface ResendEmailResponse {
  readonly id: string;
}

export class ResendPayloadConflictError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "ResendPayloadConflictError";
  }
}

/**
 * Resend-compatible email sender that distinguishes the two documented HTTP 409 responses:
 * - `409 concurrent_idempotent_requests`: retryable (another request with the same key is in flight)
 * - `409 invalid_idempotent_request`: non-retryable bug (same key reused with a different payload)
 */
export async function sendResendEmailSafe(
  baseUrl: string,
  req: WelcomeEmailRequest,
  options: {
    readonly maxAttempts?: number;
    readonly idempotencyKey?: string;
    readonly onRetry?: (attempt: number, reason: string) => void | Promise<void>;
  } = {},
): Promise<ResendEmailResponse> {
  const maxAttempts = options.maxAttempts ?? 4;
  const idempotencyKey = options.idempotencyKey ?? `welcome-email/${req.userId}`;
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const res = await fetch(`${baseUrl}/emails`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencyKey,
        },
        body: JSON.stringify({
          from: "onboarding@example.com",
          to: req.to,
          subject: req.subject,
        }),
      });

      if (res.status === 409) {
        const body = (await res.json()) as { name?: string; message?: string };
        if (body.name === "concurrent_idempotent_requests") {
          lastError = new Error(body.message ?? "concurrent_idempotent_requests");
          if (attempt < maxAttempts) {
            await options.onRetry?.(attempt, "concurrent_idempotent_requests");
            continue;
          }
          throw lastError;
        }
        throw new ResendPayloadConflictError(
          body.message ?? "Idempotency key reused with a different payload",
        );
      }

      if (res.status >= 500) {
        lastError = new Error(`HTTP ${res.status}`);
        if (attempt < maxAttempts) {
          await options.onRetry?.(attempt, `http_${res.status}`);
          continue;
        }
        throw lastError;
      }

      if (!res.ok) {
        throw new Error(`Non-retryable HTTP ${res.status}`);
      }

      return (await res.json()) as ResendEmailResponse;
    } catch (err) {
      if (err instanceof ResendPayloadConflictError) {
        throw err;
      }
      lastError = err;
      if (attempt < maxAttempts) {
        await options.onRetry?.(attempt, "network_error");
      }
    }
  }

  throw lastError ?? new Error("Email send failed after retries");
}
