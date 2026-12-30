import { Command } from "commander";

export const VERSION = "0.1.0";

/** The command-line interface. Commands are added from Milestone 3 on. */
export function createProgram(): Command {
  return new Command("mintmare")
    .description("Throw misbehaving Stellar tokens at your smart contract.")
    .version(VERSION);
}
