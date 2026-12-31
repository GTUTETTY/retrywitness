import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { type EffectLedger, validateTtlMs } from "./ledger.js";
import { GENERIC_PROFILE_DEFAULTS, type ProviderProfile } from "./profiles.js";
import type { FaultKind, RouteOptions, WitnessOptions } from "./types.js";

interface RegisteredRoute {
  readonly method: string;
  readonly path: string;
  readonly idempotencyHeader: string;
  readonly faults: readonly FaultKind[];
  readonly statusCode: number;
  readonly failureStatusCode: number;
  readonly idempotencyTtlMs: number | null | undefined;
  readonly inFlightDelayMs: number;
  readonly responseBody: RouteOptions["responseBody"];
  hitCount: number;
}

export class WitnessTransport {
  private readonly server: Server;
  private readonly sockets = new Set<Socket>();
  private readonly routes = new Map<string, RegisteredRoute>();
  private readonly inFlightKeys = new Set<string>();
  private readonly maxBodyBytes: number;
  private readonly host: string;
  private readonly profile: ProviderProfile | null;
  private baseUrl: string | null = null;
  private closed = false;

  public constructor(
    private readonly ledger: EffectLedger,
    options: WitnessOptions = {},
    profile: ProviderProfile | null = null,
  ) {
    this.maxBodyBytes = options.maxBodyBytes ?? 1024 * 1024;
    this.host = options.host ?? "127.0.0.1";
    this.profile = profile;
    this.server = createServer((req, res) => {
      void this.handleRequest(req, res);
    });
    this.server.on("connection", (socket) => {
      this.sockets.add(socket);
      socket.on("close", () => {
        this.sockets.delete(socket);
      });
    });
  }

  public get url(): string {
    if (this.baseUrl === null) {
      throw new Error("Witness transport is not listening.");
    }
    return this.baseUrl;
  }

  public registerRoute(method: string, path: string, options: RouteOptions = {}): void {
    const normMethod = method.toUpperCase();
    const normPath = path.startsWith("/") ? path : `/${path}`;
    const faults: readonly FaultKind[] =
      options.faults !== undefined
        ? [...options.faults]
        : options.fault !== undefined
          ? [options.fault]
          : [];

    const inFlightDelayMs = options.inFlightDelayMs ?? 0;
    if (!Number.isFinite(inFlightDelayMs) || inFlightDelayMs < 0) {
      throw new RangeError(
        `inFlightDelayMs must be a finite non-negative number of ms, received ${String(inFlightDelayMs)}.`,
      );
    }

    const idempotencyTtlMs =
      options.idempotencyTtlMs !== undefined
        ? validateTtlMs(options.idempotencyTtlMs)
        : undefined;

    const defaultHeader =
      this.profile?.idempotencyHeader ?? GENERIC_PROFILE_DEFAULTS.idempotencyHeader;
    const defaultStatus =
      this.profile?.defaultStatusCode ?? GENERIC_PROFILE_DEFAULTS.defaultStatusCode;
    const defaultFailureStatus =
      this.profile?.defaultFailureStatusCode ??
      GENERIC_PROFILE_DEFAULTS.defaultFailureStatusCode;

    this.routes.set(`${normMethod} ${normPath}`, {
      method: normMethod,
      path: normPath,
      idempotencyHeader: (options.idempotencyKey ?? defaultHeader).toLowerCase(),
      faults,
      statusCode: options.statusCode ?? defaultStatus,
      failureStatusCode: options.failureStatusCode ?? defaultFailureStatus,
      idempotencyTtlMs,
      inFlightDelayMs,
      responseBody: options.responseBody,
      hitCount: 0,
    });
  }

  public async listen(): Promise<void> {
    if (this.baseUrl !== null) {
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error) => {
        this.server.off("listening", onListening);
        reject(err);
      };
      const onListening = () => {
        this.server.off("error", onError);
        const addr = this.server.address() as AddressInfo | null;
        if (addr === null) {
          reject(new Error("Failed to acquire bound loopback port."));
          return;
        }
        this.baseUrl = `http://${this.host}:${addr.port}`;
        resolve();
      };
      this.server.once("error", onError);
      this.server.once("listening", onListening);
      this.server.listen(0, this.host);
    });
  }

  public async close(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.inFlightKeys.clear();
    for (const socket of this.sockets) {
      socket.destroy();
    }
    this.sockets.clear();
    if (!this.server.listening) {
      return;
    }
    await new Promise<void>((resolve, reject) => {
      this.server.close((err) => {
        if (err) {
          reject(err);
        } else {
          resolve();
        }
      });
    });
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      await this.handleRequestInner(req, res);
    } catch (err) {
      if (!res.destroyed && !res.writableEnded) {
        this.writeJson(res, 500, {
          error: "witness_internal_error",
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  private async handleRequestInner(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = (req.method ?? "GET").toUpperCase();
    const parsedUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    const path = parsedUrl.pathname;
    const route = this.routes.get(`${method} ${path}`);

    if (route === undefined) {
      this.writeJson(res, 404, {
        error: "route_not_configured",
        message: `RetryWitness has no route registered for ${method} ${path}.`,
      });
      return;
    }

    const rawHeader = req.headers[route.idempotencyHeader];
    const idempotencyKey =
      typeof rawHeader === "string"
        ? rawHeader
        : Array.isArray(rawHeader) && rawHeader.length > 0
          ? (rawHeader[0] ?? null)
          : null;

    const rawOpHeader = req.headers["x-retrywitness-operation"];
    const operationId =
      typeof rawOpHeader === "string" && rawOpHeader.trim() !== ""
        ? rawOpHeader.trim()
        : null;

    let rawBody: string;
    try {
      rawBody = await this.readBodyBounded(req);
    } catch (err) {
      if (err instanceof PayloadTooLargeError) {
        this.ledger.recordInvalidRequest(method, path, idempotencyKey, 413, operationId);
        this.writeJson(res, 413, { error: "payload_too_large" });
        return;
      }
      this.ledger.recordInvalidRequest(method, path, idempotencyKey, 400, operationId);
      if (!res.destroyed) {
        this.writeJson(res, 400, { error: "request_read_error" });
      }
      return;
    }

    let payload: unknown = null;
    if (rawBody.trim() !== "") {
      try {
        payload = JSON.parse(rawBody) as unknown;
      } catch {
        this.ledger.recordInvalidRequest(method, path, idempotencyKey, 400, operationId);
        this.writeJson(res, 400, { error: "invalid_json" });
        return;
      }
    }

    const trimmedKey =
      idempotencyKey !== null && idempotencyKey.trim() !== ""
        ? idempotencyKey.trim()
        : null;

    // Validate provider key constraints (e.g. <=256 chars) BEFORE acquiring in-flight lock
    const keyErr = this.ledger.validateIdempotencyKey(trimmedKey);
    if (keyErr !== null) {
      this.ledger.recordInvalidRequest(method, path, trimmedKey, keyErr.statusCode, operationId);
      this.writeJson(res, keyErr.statusCode, { ...keyErr.body });
      return;
    }

    const lockKey = trimmedKey !== null ? `${method}\0${path}\0${trimmedKey}` : null;

    if (route.inFlightDelayMs > 0 && lockKey !== null) {
      if (this.inFlightKeys.has(lockKey)) {
        const conflict = this.ledger.recordConcurrentConflict(
          method,
          path,
          trimmedKey,
          payload,
          operationId,
          null,
        );
        this.writeJson(
          res,
          conflict.responseStatus ?? 409,
          conflict.responseBody ?? { error: "concurrent_idempotent_requests" },
        );
        return;
      }
      this.inFlightKeys.add(lockKey);
      try {
        await delay(route.inFlightDelayMs);
      } finally {
        this.inFlightKeys.delete(lockKey);
      }
      if (this.closed || req.socket.destroyed) {
        return;
      }
    }

    const faultIndex = route.hitCount;
    route.hitCount += 1;
    const fault: FaultKind = route.faults[faultIndex] ?? "success";

    const commitInput = {
      method,
      path,
      idempotencyKey,
      operationId,
      payload,
      fault,
      statusCode: route.statusCode,
      failureStatusCode: route.failureStatusCode,
      ...(route.idempotencyTtlMs !== undefined
        ? { idempotencyTtlMs: route.idempotencyTtlMs }
        : {}),
      ...(route.responseBody !== undefined ? { responseBody: route.responseBody } : {}),
    };

    const result = this.ledger.process(commitInput);

    if (result.outcome === "disconnected-after-commit") {
      // The side effect is ALREADY committed in the ledger above.
      // Sever the TCP connection immediately before writing any HTTP status bytes.
      req.socket.destroy();
      return;
    }

    this.writeJson(
      res,
      result.responseStatus ?? 200,
      result.responseBody ?? { status: "ok" },
    );
  }

  private readBodyBounded(req: IncomingMessage): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      const chunks: Buffer[] = [];
      let total = 0;
      let settled = false;

      req.on("data", (chunk: Buffer) => {
        if (settled) {
          return;
        }
        total += chunk.length;
        if (total > this.maxBodyBytes) {
          settled = true;
          req.resume();
          reject(new PayloadTooLargeError());
          return;
        }
        chunks.push(chunk);
      });

      req.on("end", () => {
        if (settled) {
          return;
        }
        settled = true;
        resolve(Buffer.concat(chunks).toString("utf8"));
      });

      req.on("error", (err) => {
        if (settled) {
          return;
        }
        settled = true;
        reject(err);
      });
    });
  }

  private writeJson(
    res: ServerResponse,
    statusCode: number,
    payload: Record<string, unknown>,
  ): void {
    if (res.destroyed || res.writableEnded) {
      return;
    }
    const body = JSON.stringify(payload);
    res.writeHead(statusCode, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": Buffer.byteLength(body),
      Connection: "close",
    });
    res.end(body);
  }
}

class PayloadTooLargeError extends Error {
  public constructor() {
    super("Request payload exceeded maxBodyBytes");
  }
}
