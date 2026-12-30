// The two downloadable examples: each adapter is exactly what `mintmare init` writes for its WASM.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { specOf } from "../src/adapter.ts";
import { adapterText } from "../src/init.ts";

describe.each(["careless", "careful"])("the %s example", (kind) => {
  it("has the adapter `mintmare init` writes", () => {
    const wasm = readFileSync(new URL(`fixtures/example-${kind}.wasm`, import.meta.url));
    const file = `example-${kind}.wasm`;
    const adapter = new URL(`../../adapters/example-${kind}.toml`, import.meta.url);
    const written = adapterText(specOf(wasm), `example-${kind}`, file);
    expect(readFileSync(adapter, "utf8").replace(/\r\n/g, "\n")).toBe(written);
  });
});
