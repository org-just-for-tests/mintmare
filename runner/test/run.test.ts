// Whole runs on the fake network: section 12, and what happens when things go wrong.
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Keypair } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { loadAdapter, specOf } from "../src/adapter.ts";
import { adapterText } from "../src/init.ts";
import { PEOPLE, type People, payeesNamed } from "../src/lane.ts";
import { NetworkError, unanswered } from "../src/net.ts";
import {
  exitCode,
  jsonText,
  NOT_WORKING,
  type Outcome,
  type Report,
  tableText,
} from "../src/report.ts";
import { chosen, runSet } from "../src/run.ts";
import { EXPECTED, summary } from "./expected.ts";
import { type Faults, fakeChain, type Kind } from "./fake-chain.ts";

/** The adapter `mintmare init` writes for an example, unchanged unless asked. */
function adapterFor(kind: Kind, change: (text: string) => string = (text) => text) {
  const folder = mkdtempSync(join(tmpdir(), "mintmare-"));
  const wasm = new URL(`./fixtures/example-${kind}.wasm`, import.meta.url);
  copyFileSync(wasm, join(folder, "c.wasm"));
  const text = adapterText(specOf(readFileSync(wasm)), kind, "c.wasm");
  writeFileSync(join(folder, "mintmare.toml"), change(text));
  return loadAdapter(join(folder, "mintmare.toml"));
}

const people = () =>
  Object.fromEntries(PEOPLE.map((person) => [person, Keypair.random()])) as People;

const run = (kind: Kind, faults: Faults = {}, only?: string[], change?: (text: string) => string) =>
  runSet(adapterFor(kind, change), fakeChain(kind, faults), chosen(only), people, () => {});

const report = (outcome: Outcome): Report => ({
  ...outcome,
  version: "0.1.0",
  network: "testnet",
  contract: { file: "c.wasm", sha256: "ab".repeat(32) },
  seconds: 1,
  exitCode: exitCode(outcome),
});

describe("a run on the fake network", () => {
  it.each(["careless", "careful"] as const)("gives section 12 for the %s escrow", async (kind) => {
    const outcome = await run(kind);
    expect(summary(outcome)).toEqual(EXPECTED[kind]);
    expect(outcome.deployments).toBe(20);
    expect(exitCode(outcome)).toBe(kind === "careless" ? 1 : 0);
  });

  it("shows the numbers that prove every FAIL", async () => {
    const table = tableText(report(await run("careless")));
    expect(table).toContain("FEE       FAIL  recorded 1000, received 990  K1 K2");
    expect(table).toContain("NOOP      FAIL  recorded 1000, received 0  K1 K2");
    expect(table).toContain("good got 0 of 500 in the payout with `bad` in trouble  K2");
    expect(table).toContain("nobody could be paid; 600 is stuck in the contract  K2");
    expect(table).toContain("5 failed.");
    expect(table).toContain("need someone to accept a custom token");
  });

  it("says what a clawback left behind", async () => {
    const table = tableText(report(await run("careful", {}, ["clawback"])));
    expect(table).toContain("contract owes 400 more than it holds; good got 300, bad got 300");
  });

  it("puts no secret key in either form of the report", async () => {
    const made = report(await run("careless"));
    expect(`${tableText(made)}${jsonText(made)}`).not.toMatch(/\bS[A-Z2-7]{55}\b/);
  });

  it("runs only what was asked, and always GOOD", async () => {
    const outcome = await run("careful", {}, ["fee", "frozen"]);
    expect(outcome.rows.map((row) => row.id)).toEqual(["GOOD", "FROZEN", "FEE"]);
    expect(() => chosen(["FEEE"])).toThrow("there is no FEEE");
  });

  it("gives ERROR, never FAIL, for a lane the network lost, and exit code 3", async () => {
    // Lost after the trouble started, when a careless escrow would otherwise be failing.
    const network = (id: string, fn: string) =>
      id === "FROZEN" && fn === "payout" ? new NetworkError("transaction FAILED: abc") : undefined;
    const outcome = await run("careless", { network });
    const frozen = outcome.rows.find((row) => row.id === "FROZEN");
    expect(frozen).toMatchObject({ verdict: "ERROR", error: "transaction FAILED: abc" });
    expect(summary(outcome).NOTRUST).toBe("FAIL K2");
    expect(exitCode(outcome)).toBe(3);
    expect(tableText(report(outcome))).toContain("1 could not be tested.");
  });

  it("does not blame the adapter or the network when an account runs out of XLM", async () => {
    const network = () => unanswered("result: tx_insufficient_balance");
    const outcome = await run("careful", { network });
    expect(exitCode(outcome)).toBe(2);
    const table = tableText(report(outcome));
    expect(table).toContain("GOOD could not be tested");
    expect(table).toContain("ran out of test XLM");
    expect(table).not.toContain(NOT_WORKING);
  });

  it("asks again when a read gets no answer", async () => {
    let lost = 1;
    const network = (_id: string, fn: string) =>
      fn === "balance" && lost-- > 0 ? new NetworkError("429 too many requests") : undefined;
    const outcome = await run("careful", { network }, []);
    expect(summary(outcome)).toEqual({ GOOD: "PASS" });
  }, 30_000);

  it("shows only GOOD, and exit code 2, when a normal token does not work", async () => {
    // The adapter asks for more than the payer has.
    const wrong = (text: string) => text.replace('amount = "{amount}"', 'amount = "{amount*10}"');
    const outcome = await run("careless", {}, undefined, wrong);
    expect(outcome.controlPassed).toBe(false);
    expect(outcome.rows.map((row) => row.id)).toEqual(["GOOD"]);
    expect(exitCode(outcome)).toBe(2);
    expect(tableText(report(outcome))).toContain(NOT_WORKING);
  });

  it("fails K4 when a failed call leaves something behind", async () => {
    const outcome = await run("careless", { leak: 5n }, ["notrust"]);
    const found = outcome.rows[1]?.findings.find((one) => one.id === "K4");
    expect(found).toMatchObject({ result: "FAIL" });
    expect(found?.detail).toContain("payout failed but the balance of");
  });

  it("fails K2 when a clawback locks a contract that pays one person", async () => {
    const one = (text: string) => text.replace('  "{first}",\n', "");
    const outcome = await run("careless", {}, ["clawback"], one);
    expect(summary(outcome)).toEqual({ GOOD: "PASS", CLAWBACK: "FAIL K2" });
  });

  it("uses one copy and pays `bad` when the adapter names one payee", async () => {
    const one = (text: string) => text.replace('  "{first}",\n', "");
    expect(payeesNamed(adapterFor("careful", one))).toEqual(["second"]);
    const outcome = await run("careful", {}, ["notrust", "clawback"], one);
    expect(summary(outcome)).toEqual({ GOOD: "PASS", NOTRUST: "PASS", CLAWBACK: "NOTE" });
    expect(outcome.deployments).toBe(3);
  });
});
