import { writeFileSync } from "node:fs";
import { basename, relative, resolve } from "node:path";
import { Command, Option } from "commander";
import { listText, sharedText } from "./set.ts";

export const VERSION = "0.3.0";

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
    .command("shared")
    .description("addresses of the public set on testnet")
    .action(() => void program.configureOutput().writeOut?.(`${sharedText()}\n`));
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
  program
    .command("run")
    .description("throw every token of the set at your contract")
    .option("--config <file>", "the adapter", ADAPTER)
    .option("--only <tokens>", "run some of them, such as FEE,FROZEN (GOOD always runs)")
    .addOption(
      new Option("--network <name>", "where to run")
        .choices(["testnet", "local"])
        .default("testnet"),
    )
    .option("--rpc <url>", "use another RPC for the same network")
    .option("--json", "print JSON")
    .option("--keep", "keep keys in .mintmare/ for debugging")
    .exitOverride((error) => process.exit(error.exitCode === 0 ? 0 : 2))
    .action(async (options: RunOptions) => void (await runCommand(program, options)));
  return program;
}

interface RunOptions {
  config: string;
  only?: string;
  network: "testnet" | "local";
  rpc?: string;
  json?: boolean;
  keep?: boolean;
}

async function runCommand(program: Command, options: RunOptions): Promise<void> {
  const { run } = await import("./run.ts");
  const { jsonText, tableText } = await import("./report.ts");
  const out = program.configureOutput();
  try {
    const report = await run(
      {
        config: options.config,
        network: options.network,
        keep: options.keep ?? false,
        version: VERSION,
        ...(options.only !== undefined && { only: options.only.split(",") }),
        ...(options.rpc !== undefined && { rpc: options.rpc }),
      },
      // Progress goes to stderr, so that --json prints nothing but JSON.
      (text) => out.writeErr?.(`  ${text}\n`),
    );
    out.writeOut?.(`${options.json ? jsonText(report) : tableText(report)}\n`);
    process.exitCode = report.exitCode;
  } catch (error) {
    // Nothing that goes wrong here may end with 1, which means your contract failed.
    const name = error instanceof Error ? error.name : "";
    const message = error instanceof Error ? error.message : String(error);
    const lead: Record<string, string> = {
      AdapterError: "",
      NetworkError: "Network trouble: ",
      ContractFailure: "The network refused your contract: ",
    };
    out.writeErr?.(`${lead[name] ?? "Mintmare could not finish: "}${message}\n`);
    process.exitCode = name === "NetworkError" ? 3 : 2;
  }
}
