// Milestone 5 gate: both examples match section 12, twice in a row. On testnet, or with `local`.
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { specOf } from "../src/adapter.ts";
import { adapterText } from "../src/init.ts";
import { VERSION } from "../src/program.ts";
import { tableText } from "../src/report.ts";
import { run } from "../src/run.ts";
import { EXPECTED, summary } from "../test/expected.ts";

/** A folder with an example's WASM and the adapter `mintmare init` writes, unchanged. */
function folderFor(kind: "careless" | "careful") {
  const folder = mkdtempSync(join(tmpdir(), `mintmare-${kind}-`));
  const wasm = new URL(`../test/fixtures/example-${kind}.wasm`, import.meta.url);
  const file = `example-${kind}.wasm`;
  copyFileSync(wasm, join(folder, file));
  const text = adapterText(specOf(readFileSync(wasm)), `example-${kind}`, file);
  writeFileSync(join(folder, "mintmare.toml"), text);
  return folder;
}

const network = process.argv[2] === "local" ? "local" : "testnet";
let failures = 0;
for (const round of [1, 2]) {
  for (const kind of ["careless", "careful"] as const) {
    console.log(`\n== run ${round}, ${kind}`);
    process.chdir(folderFor(kind));
    const options = { config: "mintmare.toml", network, keep: false } as const;
    const report = await run({ ...options, version: VERSION }, () => {});
    console.log(tableText(report));
    const found = summary(report);
    const wrong = Object.entries(EXPECTED[kind]).filter(([id, want]) => found[id] !== want);
    for (const [id, want] of wrong)
      console.log(`  not as section 12: ${id} is ${found[id]}, expected ${want}`);
    const exit = kind === "careless" ? 1 : 0;
    const ok = wrong.length === 0 && report.exitCode === exit && report.deployments === 29;
    if (!ok) failures++;
    console.log(
      `${ok ? "ok  " : "FAIL"} ${report.seconds} seconds, ${report.deployments} deployments, exit code ${report.exitCode}`,
    );
  }
}
console.log(
  failures === 0
    ? "\nBoth examples matched section 12, twice."
    : `\n${failures} of 4 runs did not match.`,
);
process.exitCode = failures === 0 ? 0 : 1;
