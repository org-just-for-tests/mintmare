import { writeFileSync } from "node:fs";
import { basename, relative, resolve } from "node:path";
import { Command } from "commander";
import { listText } from "./set.ts";

export const VERSION = "0.1.0";

const ADAPTER = "mintmare.toml";

/** Writes a starting adapter in the current folder. An existing one is never overwritten. */
async function init(wasm: string): Promise<string> {
  // Loaded here because the Stellar SDK is slow to start, and `list` does not need it.
  const { AdapterError, readWasm, specOf } = await import("./adapter.ts");
  const { adapterText } = await import("./init.ts");
  const file = resolve(wasm);
  const spec = specOf(readWasm(file));
  const path = relative(process.cwd(), file).replaceAll("\\", "/");
  const text = adapterText(spec, basename(file, ".wasm"), path);
  try {
    writeFileSync(ADAPTER, text, { flag: "wx" });
  } catch (error) {
    const exists = error instanceof Error && "code" in error && error.code === "EEXIST";
    throw new AdapterError([
      exists ? `${ADAPTER} is already here. Move it away first.` : `cannot write ${ADAPTER}`,
    ]);
  }
  const todo = text.split("\n").filter((line) => /^[^#]*"TODO"/.test(line)).length;
  const next = todo > 0 ? `Fill in the ${todo} TODO lines and check` : "Check";
  return `Wrote ${ADAPTER}. ${next} the guessed values before using it.`;
}

/** The command-line interface. */
export function createProgram(): Command {
  const program = new Command("mintmare")
    .description("Throw misbehaving Stellar tokens at your smart contract.")
    .version(VERSION);
  program
    .command("list")
    .description("show the set of tokens, in plain words")
    .action(() => void program.configureOutput().writeOut?.(`${listText()}\n`));
  program
    .command("init")
    .description(`write a starting ${ADAPTER} for a contract`)
    .requiredOption("--wasm <file>", "the contract as WASM")
    .action(async (options: { wasm: string }) => {
      try {
        program.configureOutput().writeOut?.(`${await init(options.wasm)}\n`);
      } catch (error) {
        if (!(error instanceof Error) || error.name !== "AdapterError") throw error;
        program.error(error.message, { exitCode: 2 });
      }
    });
  return program;
}
