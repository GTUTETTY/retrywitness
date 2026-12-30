import {
  assertAttempts,
  assertEffects,
  assertNoExpiredRecommits,
  assertOperationIdentities,
  assertStableKey,
} from "./assertions.js";
import { WitnessClock } from "./clock.js";
import { EffectLedger } from "./ledger.js";
import { resolveProviderProfile, type ProviderProfile } from "./profiles.js";
import { WitnessTransport } from "./transport.js";
import type { RouteOptions, WitnessOptions, WitnessSnapshot } from "./types.js";

export class Witness implements AsyncDisposable {
  public readonly clock: WitnessClock;
  public readonly profile: ProviderProfile | null;
  private readonly ledger: EffectLedger;
  private readonly transport: WitnessTransport;

  public constructor(options: WitnessOptions = {}) {
    this.profile = resolveProviderProfile(options.profile);
    this.clock = new WitnessClock(options.clock ?? "system", options.startTimeMs);
    this.ledger = new EffectLedger({
      clock: this.clock,
      profile: this.profile,
      ...(options.idempotencyTtlMs !== undefined
        ? { defaultTtlMs: options.idempotencyTtlMs }
        : {}),
    });
    this.transport = new WitnessTransport(this.ledger, options, this.profile);
  }

  public get url(): string {
    return this.transport.url;
  }

  public async start(): Promise<void> {
    await this.transport.listen();
  }

  public post(path: string, options?: RouteOptions): this {
    this.transport.registerRoute("POST", path, options);
    return this;
  }

  public put(path: string, options?: RouteOptions): this {
    this.transport.registerRoute("PUT", path, options);
    return this;
  }

  public snapshot(): WitnessSnapshot {
    return this.ledger.snapshot();
  }

  public assertAttempts(expected: number): void {
    assertAttempts(this.ledger.snapshot(), expected);
  }

  public assertEffects(expected: number): void {
    assertEffects(this.ledger.snapshot(), expected);
  }

  public assertStableKey(): void {
    assertStableKey(this.ledger.snapshot());
  }

  public assertOperationIdentities(operationIdsByAttempt: readonly string[]): void {
    assertOperationIdentities(this.ledger.snapshot(), operationIdsByAttempt);
  }

  public assertNoExpiredRecommits(): void {
    assertNoExpiredRecommits(this.ledger.snapshot());
  }

  public async close(): Promise<void> {
    await this.transport.close();
  }

  public async [Symbol.asyncDispose](): Promise<void> {
    await this.close();
  }
}

export async function createWitness(options?: WitnessOptions): Promise<Witness> {
  const witness = new Witness(options);
  await witness.start();
  return witness;
}
