import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);
const CLI_PATH = resolve(import.meta.dirname, "../../dist/cli.js");

describe("retrywitness CLI", () => {
  it("runs `demo` and prints both the caught duplicate failure and the safe pass", async () => {
    const { stdout } = await execFileAsync(process.execPath, [CLI_PATH, "demo"]);
    expect(stdout).toContain("RetryWitness v0.1.0");
    expect(stdout).toContain("FAIL (duplicate!)");
    expect(stdout).toContain("Lost response after commit");
    expect(stdout).toContain("Two distinct orders + retry");
    expect(stdout).toContain("Expected 1 committed effect(s), received 2.");
  });

  it("runs `demo --json` and emits structured JSON with all 4 scenarios", async () => {
    const { stdout } = await execFileAsync(process.execPath, [CLI_PATH, "demo", "--json"]);
    const parsed = JSON.parse(stdout) as {
      tool: string;
      scenarios: Array<{ name: string; worker: string; effects: number; passed: boolean }>;
    };
    expect(parsed.tool).toBe("retrywitness");
    expect(parsed.scenarios).toHaveLength(4);
    expect(parsed.scenarios[1]?.worker).toBe("unsafe");
    expect(parsed.scenarios[1]?.effects).toBe(2);
    expect(parsed.scenarios[1]?.passed).toBe(false);
    expect(parsed.scenarios[2]?.worker).toBe("safe");
    expect(parsed.scenarios[2]?.effects).toBe(1);
    expect(parsed.scenarios[2]?.passed).toBe(true);
  });

  it("runs `demo expiry` and catches duplicate commit after 25h TTL expiry", async () => {
    const { stdout } = await execFileAsync(process.execPath, [CLI_PATH, "demo", "expiry"]);
    expect(stdout).toContain("resend-email");
    expect(stdout).toContain("Retry after  1 second");
    expect(stdout).toContain("Retry after 23 hours");
    expect(stdout).toContain("Retry after 25 hours");
    expect(stdout).toContain("FAIL (TTL expired!)");
    expect(stdout).toContain("retention window expired");
  });

  it("runs `demo expiry --json` with 1s PASS, 23h PASS, and 25h FAIL", async () => {
    const { stdout } = await execFileAsync(process.execPath, [
      CLI_PATH,
      "demo",
      "expiry",
      "--json",
    ]);
    const parsed = JSON.parse(stdout) as {
      scenario: string;
      profile: string;
      ttlHours: number;
      cases: Array<{ retryAfter: string; effects: number; passed: boolean }>;
    };
    expect(parsed.scenario).toBe("expiry");
    expect(parsed.profile).toBe("resend-email@2026-12");
    expect(parsed.ttlHours).toBe(24);
    expect(parsed.cases.map((c) => [c.retryAfter, c.effects, c.passed])).toEqual([
      ["1s", 1, true],
      ["23h", 1, true],
      ["25h", 2, false],
    ]);
  });

  it("exits with code 2 on unknown command", async () => {
    try {
      await execFileAsync(process.execPath, [CLI_PATH, "nonexistent"]);
      expect.unreachable("CLI should exit non-zero on unknown command");
    } catch (err) {
      const e = err as { code?: number; stderr?: string };
      expect(e.code).toBe(2);
      expect(e.stderr).toContain("Unknown command");
    }
  });
});
