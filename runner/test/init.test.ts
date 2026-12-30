// `mintmare init`, run as a person would run it, on the two examples and on `shapes`.
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { functionNames, loadAdapter, specOf } from "../src/adapter.ts";

const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));

function init(fixture: string) {
  const folder = mkdtempSync(join(tmpdir(), "mintmare-"));
  copyFileSync(new URL(`./fixtures/${fixture}.wasm`, import.meta.url), join(folder, "c.wasm"));
  const run = () =>
    spawnSync(process.execPath, [cli, "init", "--wasm", "c.wasm"], {
      cwd: folder,
      encoding: "utf8",
    });
  const first = run();
  expect(first.stderr).toBe("");
  const file = join(folder, "mintmare.toml");
  return { file, run, output: first.stdout, text: readFileSync(file, "utf8") };
}

describe("mintmare init", { timeout: 30_000 }, () => {
  it.each(["example-careful", "example-careless"])("needs no edits for %s", (fixture) => {
    const made = init(fixture);
    expect(made.text).not.toContain('"TODO"');
    const adapter = loadAdapter(made.file);
    expect(adapter.deposit).toMatchObject({ fn: "deposit", as: "payer" });
    expect(adapter.deposit.args).toEqual({ token: "{token}", from: "{payer}", amount: "{amount}" });
    expect(adapter.payout.args).toEqual({ payees: ["{first}", "{second}"] });
    expect(adapter.books?.fn).toBe("held");
    expect(adapter.claim?.fn).toBe(fixture === "example-careful" ? "claim" : undefined);
  });

  it("never overwrites a file", () => {
    const made = init("example-careful");
    const second = made.run();
    expect(second.status).toBe(2);
    expect(second.stderr).toContain("mintmare.toml is already here");
  });

  it("writes TODO where it cannot guess, which stops a run", () => {
    const made = init("shapes");
    expect(made.output).toContain("TODO");
    expect(() => loadAdapter(made.file)).toThrow("is still TODO");
    const spec = specOf(readFileSync(new URL("./fixtures/shapes.wasm", import.meta.url)));
    for (const name of functionNames(spec)) expect(made.text).toContain(name);
  });

  it("says what is wrong with a file that is no contract", () => {
    const folder = mkdtempSync(join(tmpdir(), "mintmare-"));
    const run = spawnSync(process.execPath, [cli, "init", "--wasm", "none.wasm"], {
      cwd: folder,
      encoding: "utf8",
    });
    expect(run.status).toBe(2);
    expect(run.stderr).toContain("cannot read the WASM file");
  });
});
