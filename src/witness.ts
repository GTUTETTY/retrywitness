import {
  assertAttempts,
  assertEffects,
  assertOperationIdentities,
  assertStableKey,
} from "./assertions.js";
import { EffectLedger } from "./ledger.js";
import { WitnessTransport } from "./transport.js";
import type { RouteOptions, WitnessOptions, WitnessSnapshot } from "./types.js";

export class Witness implements AsyncDisposable {
  private readonly ledger: EffectLedger;
  private readonly transport: WitnessTransport;

  public constructor(options: WitnessOptions = {}) {
    this.ledger = new EffectLedger();
    this.transport = new WitnessTransport(this.ledger, options);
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
