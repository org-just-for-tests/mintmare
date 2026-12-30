// The hash check: every WASM file in the runner is the one its manifest names.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe.each(["../wasm/", "./fixtures/"])("the WASM files in %s", (dir) => {
  const folder = new URL(dir, import.meta.url);
  const manifest: Record<string, { sha256: string }> = JSON.parse(
    readFileSync(new URL("manifest.json", folder), "utf8"),
  );

  it("are all listed, and no others", () => {
    const files = readdirSync(folder).filter((file) => file.endsWith(".wasm"));
    expect(files.sort()).toEqual(Object.keys(manifest).sort());
  });

  it.each(Object.entries(manifest))("%s matches its hash", (file, entry) => {
    const wasm = readFileSync(new URL(file, folder));
    expect(createHash("sha256").update(wasm).digest("hex")).toBe(entry.sha256);
  });
});
