// The shared public set, with no network: its addresses, and what `mintmare shared` prints.
import { readFileSync } from "node:fs";
import { Asset, Keypair, StrKey } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { contractIdFor, TESTNET } from "../src/net.ts";
import { createProgram } from "../src/program.ts";
import { plan, type Registry, saltFor } from "../src/shared.ts";

const registry: Registry = JSON.parse(
  readFileSync(new URL("../../shared/registry.json", import.meta.url), "utf8"),
);
const names = [
  "GOOD",
  "NOTRUST",
  "FROZEN",
  "CLAWBACK",
  "GATED",
  "FEE",
  "NOOP",
  "DECIMALS0",
  "DECIMALS18",
  "TRAP",
];

describe("the shared set", () => {
  it("follows from the secret, so a testnet reset keeps the addresses", () => {
    const secret = Keypair.random().secret();
    const set = plan(TESTNET, secret);
    expect(plan(TESTNET, secret)).toEqual(set);
    expect(plan(TESTNET, Keypair.random().secret()).desk).not.toBe(set.desk);
    expect(Object.keys(set.tokens)).toEqual(names);
    expect(JSON.stringify(set)).not.toContain(secret);
  });

  it("has a registry whose addresses belong together", () => {
    expect(Object.keys(registry.tokens)).toEqual(names);
    const fromDeployer = (name: string) => contractIdFor(TESTNET, registry.deployer, saltFor(name));
    expect(registry.desk).toBe(fromDeployer("Desk"));
    for (const [name, token] of Object.entries(registry.tokens)) {
      if (!token.asset) {
        expect(token.address).toBe(fromDeployer(name));
        continue;
      }
      const [code, issuer] = token.asset.split(":") as [string, string];
      expect(code).toBe(name);
      expect(token.address).toBe(new Asset(code, issuer).contractId(TESTNET.networkPassphrase));
    }
  });

  it("holds no secret key", () => {
    const words = JSON.stringify(registry).match(/[A-Z2-7]{56}/g) ?? [];
    expect(words.filter((word) => StrKey.isValidEd25519SecretSeed(word))).toEqual([]);
  });

  it("is what `mintmare shared` prints", async () => {
    let printed = "";
    const program = createProgram().configureOutput({ writeOut: (text) => (printed += text) });
    await program.parseAsync(["shared"], { from: "user" });
    expect(printed).toContain(registry.desk);
    for (const token of Object.values(registry.tokens)) expect(printed).toContain(token.address);
  });
});
