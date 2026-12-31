// Whole runs on the fake network: section 12, and what happens when things go wrong.
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Keypair, xdr } from "@stellar/stellar-sdk";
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

const run = (
  kind: Kind,
  faults: Faults = {},
  only?: string[],
  change?: (text: string) => string,
) => {
  const adapter = adapterFor(kind, change);
  const ids = chosen(only, adapter.refund !== undefined);
  return runSet(adapter, fakeChain(kind, faults), ids, people, () => {});
};

/** The adapter without its refund tables. */
const noRefund = (text: string) => text.replace(/\n\[refund\][\s\S]*?(?=\n\[books\])/, "");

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
    expect(outcome.deployments).toBe(29);
    expect(exitCode(outcome)).toBe(kind === "careless" ? 1 : 0);
  });

  it("shows the numbers that prove every FAIL", async () => {
    const table = tableText(report(await run("careless")));
    expect(table).toContain("FEE             FAIL  recorded 1000, received 990  K1 K2");
    expect(table).toContain("NOOP            FAIL  recorded 1000, received 0  K1 K2");
    expect(table).toContain("good got 0 of 500 in the payout with `bad` in trouble  K2");
    expect(table).toContain("nobody could be paid; 600 is stuck in the contract  K2");
    expect(table).toContain("9 failed.");
    expect(table).toContain("need someone to accept a custom token");
  });

  it("shows what a lying token and a huge deposit leave stuck", async () => {
    const table = tableText(report(await run("careless", {}, ["liar", "huge"])));
    expect(table).toContain("good got 0 of 500; 1000 is still in the contract  K3");
    expect(table).toContain("HUGE      FAIL  good got 0 of 50000000000000000  K2 K3");
    expect(table).not.toContain("with `bad` in trouble");
  });

  it("says what a balance that grew left behind", async () => {
    const table = tableText(report(await run("careful", {}, ["grows"])));
    expect(table).toContain("the balance grew by 100; 100 is left in the contract");
  });

  it("fails a contract that insists its balance matches its books, once the balance grows", async () => {
    const outcome = await run("careless", { strict: true }, ["grows"]);
    expect(summary(outcome)).toEqual({ GOOD: "PASS", GROWS: "FAIL K2" });
  });

  it("takes an amount the contract has no room for as a refusal, not as an error", async () => {
    const adapter = adapterFor("careful");
    const u64 = xdr.ScSpecTypeDef.scSpecTypeU64();
    const spec = Object.create(adapter.spec) as typeof adapter.spec;
    spec.getFunc = (name: string) => {
      const fn = adapter.spec.getFunc(name);
      if (name !== "deposit") return fn;
      const inputs = fn.inputs.map((one) =>
        one.name.toString() === "amount" ? { name: one.name, type: u64 } : one,
      );
      return { name: fn.name, outputs: fn.outputs, inputs } as typeof fn;
    };
    const ids = chosen(["huge"], true);
    const outcome = await runSet({ ...adapter, spec }, fakeChain("careful"), ids, people, () => {});
    const huge = outcome.rows.at(-1);
    expect(huge?.verdict).toBe("NOTE");
    expect(huge?.findings.at(-1)?.detail).toContain("having no room for an amount this large");
    expect(exitCode(outcome)).toBe(0);
  });

  it("says what a lost refund left behind", async () => {
    const table = tableText(report(await run("careless", {}, ["refund-frozen"])));
    const proof = "payer got back 0 of 1000; 1000 is still in the contract  K3";
    expect(table).toContain(`REFUND-FROZEN   FAIL  ${proof}`);
    expect(table).toContain("REFUND          PASS");
  });

  it("passes a refund that fails while the payer is in trouble and works afterwards", async () => {
    const outcome = await run("careless", { plainRefund: true }, [
      "refund-frozen",
      "refund-notrust",
    ]);
    expect(summary(outcome)).toMatchObject({ "REFUND-FROZEN": "PASS", "REFUND-NOTRUST": "PASS" });
    const calls = outcome.rows.at(-1)?.calls.map((one) => `${one.step} ${one.ok}`);
    expect(calls?.slice(-2)).toEqual(["refund false", "refund again true"]);
  });

  it("judges no other refund when the refund fails with a good token", async () => {
    const outcome = await run("careful", { noRefund: true });
    expect(outcome.rows.map((row) => row.id).filter((id) => id.startsWith("REFUND"))).toEqual([
      "REFUND",
    ]);
    expect(exitCode(outcome)).toBe(2);
    const table = tableText(report(outcome));
    expect(table).toContain("the refund was refused with error 7");
    expect(table).toContain("so the other refund rows were not judged");
  });

  it("does not blame the refund when the network lost its row", async () => {
    const network = (id: string, fn: string) =>
      id === "REFUND" && fn === "refund" ? new NetworkError("fetch failed") : undefined;
    const outcome = await run("careful", { network });
    expect(outcome.rows.find((row) => row.id === "REFUND")?.verdict).toBe("ERROR");
    expect(exitCode(outcome)).toBe(3);
    const table = tableText(report(outcome));
    expect(table).toContain(
      "REFUND could not be tested, so the other refund rows were not judged.",
    );
    expect(table).not.toContain("does not work");
  });

  it("leaves the refund path out without [refund], and says so", async () => {
    const outcome = await run("careful", {}, undefined, noRefund);
    expect(outcome.rows).toHaveLength(12);
    expect(outcome.deployments).toBe(26);
    expect(tableText(report(outcome))).toContain("the adapter has no [refund]");
    expect(() => chosen(["refund-frozen"])).toThrow("needs [refund]");
  });

  it("waits out `wait` before each refund", async () => {
    const adapter = adapterFor("careful", (text) => text.replace(/# wait = "60"/, 'wait = "60"'));
    const slept: number[] = [];
    const chain = { ...fakeChain("careful"), sleep: async (ms: number) => void slept.push(ms) };
    const outcome = await runSet(adapter, chain, chosen(undefined, true), people, () => {});
    expect(summary(outcome)).toEqual(EXPECTED.careful);
    expect(slept).toHaveLength(3);
    for (const ms of slept) {
      expect(ms).toBeGreaterThan(65_000);
      expect(ms).toBeLessThanOrEqual(70_000);
    }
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
