import { Command } from "commander";
import { listText } from "./set.ts";

export const VERSION = "0.1.0";

/** The command-line interface. */
export function createProgram(): Command {
  const program = new Command("mintmare")
    .description("Throw misbehaving Stellar tokens at your smart contract.")
    .version(VERSION);
  program
    .command("list")
    .description("show the set of tokens, in plain words")
    .action(() => void program.configureOutput().writeOut?.(`${listText()}\n`));
  return program;
}
