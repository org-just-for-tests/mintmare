import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createProgram } from "../src/program.ts";

describe("the command", () => {
  it("is called mintmare and reports the version in package.json", () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    const program = createProgram();
    expect(program.name()).toBe("mintmare");
    expect(program.version()).toBe(pkg.version);
  });

  it("lists all twelve tokens of the set, then the refund rows", async () => {
    let printed = "";
    const program = createProgram().configureOutput({ writeOut: (text) => (printed += text) });
    await program.parseAsync(["list"], { from: "user" });
    const listed = [...printed.matchAll(/^ {2}([A-Z][A-Z-]+)/gm)].map((found) => found[1]);
    const ids = [
      "GOOD",
      "NOTRUST",
      "FROZEN",
      "CLAWBACK",
      "GATED",
      "FEE",
      "NOOP",
      "DECIMALS",
      "TRAP",
      "LIAR",
      "GROWS",
      "HUGE",
      "REFUND",
      "REFUND-FROZEN",
      "REFUND-NOTRUST",
    ];
    expect(listed).toEqual(ids);
  });
});
