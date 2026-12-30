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
});
