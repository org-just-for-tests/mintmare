import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const fixtures = new URL("./fixtures/", import.meta.url);
const manifest: Record<string, { sha256: string }> = JSON.parse(
  readFileSync(new URL("manifest.json", fixtures), "utf8"),
);

describe("the WASM fixtures", () => {
  it.each(Object.entries(manifest))("%s is the file the manifest names", (file, entry) => {
    const wasm = readFileSync(new URL(file, fixtures));
    expect(createHash("sha256").update(wasm).digest("hex")).toBe(entry.sha256);
  });
});
