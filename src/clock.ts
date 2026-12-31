import type { ClockMode, DurationInput } from "./types.js";

const DEFAULT_MANUAL_START_MS = Date.UTC(2026, 0, 1, 0, 0, 0);
/** Maximum safe epoch timestamp representable by JavaScript Date.prototype.toISOString(). */
export const MAX_EPOCH_MS = 8_640_000_000_000_000;

function assertValidEpochMs(ms: number, label: string): void {
  if (!Number.isFinite(ms) || ms < 0 || ms > MAX_EPOCH_MS) {
    throw new RangeError(
      `${label} must be a finite epoch timestamp between 0 and ${MAX_EPOCH_MS}, received ${String(ms)}.`,
    );
  }
}

export function durationToMs(input: DurationInput): number {
  if (typeof input === "number") {
    if (!Number.isFinite(input) || input < 0) {
      throw new RangeError(
        `Clock duration must be a finite non-negative number of ms, received ${String(input)}.`,
      );
    }
    return input;
  }

  const ms =
    (input.ms ?? 0) +
    (input.milliseconds ?? 0) +
    (input.seconds ?? 0) * 1_000 +
    (input.minutes ?? 0) * 60_000 +
    (input.hours ?? 0) * 3_600_000 +
    (input.days ?? 0) * 86_400_000;

  if (!Number.isFinite(ms) || ms < 0) {
    throw new RangeError(
      `Clock duration must be finite and non-negative, resolved to ${String(ms)} ms.`,
    );
  }
  return ms;
}

export function formatDurationCompact(ms: number): string {
  if (ms === 0) {
    return "0ms";
  }
  const abs = Math.abs(ms);
  const sign = ms < 0 ? "-" : "";
  if (abs < 1_000) {
    return `${sign}${Math.round(abs)}ms`;
  }
  if (abs < 60_000) {
    const s = abs / 1_000;
    return `${sign}${Number.isInteger(s) ? s : s.toFixed(1)}s`;
  }
  if (abs < 3_600_000) {
    const m = abs / 60_000;
    return `${sign}${Number.isInteger(m) ? m : m.toFixed(1)}m`;
  }
  const h = abs / 3_600_000;
  return `${sign}${Number.isInteger(h) ? h : h.toFixed(1)}h`;
}

export class WitnessClock {
  public readonly mode: ClockMode;
  public readonly initialMs: number;
  private currentMs: number;

  public constructor(mode: ClockMode = "system", startTimeMs?: number) {
    this.mode = mode;
    if (startTimeMs !== undefined) {
      assertValidEpochMs(startTimeMs, "startTimeMs");
    }
    this.initialMs = mode === "manual" ? (startTimeMs ?? DEFAULT_MANUAL_START_MS) : Date.now();
    this.currentMs = this.initialMs;
  }

  public nowMs(): number {
    return this.mode === "manual" ? this.currentMs : Date.now();
  }

  public nowIso(): string {
    return new Date(this.nowMs()).toISOString();
  }

  public elapsedMs(): number {
    return this.nowMs() - this.initialMs;
  }

  public advance(duration: DurationInput): number {
    if (this.mode !== "manual") {
      throw new Error(
        'Cannot advance a system clock. Construct createWitness({ clock: "manual" }) to use virtual time.',
      );
    }
    const delta = durationToMs(duration);
    const next = this.currentMs + delta;
    assertValidEpochMs(next, "Clock timestamp after advance()");
    this.currentMs = next;
    return this.currentMs;
  }

  public set(timestamp: number | Date): number {
    if (this.mode !== "manual") {
      throw new Error(
        'Cannot set a system clock. Construct createWitness({ clock: "manual" }) to use virtual time.',
      );
    }
    const target = timestamp instanceof Date ? timestamp.getTime() : timestamp;
    assertValidEpochMs(target, "Clock timestamp");
    if (target < this.currentMs) {
      throw new RangeError(
        `Manual WitnessClock is monotonic and cannot move backwards (${target} < ${this.currentMs}).`,
      );
    }
    this.currentMs = target;
    return this.currentMs;
  }
}
