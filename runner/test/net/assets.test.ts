// The self-test: each token is bad in exactly the right way, and normal in every other way.
// It runs on testnet, or on a local network with MINTMARE_NETWORK=local: pnpm gate:m3
import { readFileSync } from "node:fs";
import type { Keypair } from "@stellar/stellar-sdk";
import { beforeAll, describe, type ExpectStatic, it } from "vitest";
import { makeAccounts } from "../../src/accounts.ts";
import * as assets from "../../src/assets.ts";
import {
  type CallResult,
  call,
  deploy,
  LOCAL,
  type Net,
  rpcServer,
  TESTNET,
} from "../../src/net.ts";

const net: Net = process.env.MINTMARE_NETWORK === "local" ? LOCAL : TESTNET;
const probeWasm = readFileSync(new URL("../fixtures/probe.wasm", import.meta.url));

// The built-in asset contract's numbers (section 2.2), and OddCoin's for a crash on purpose.
const NO_FREEZING = 2;
const BALANCE_TOO_LOW = 10;
const NOT_AUTHORISED = 11;
const NO_TRUSTLINE = 13;
const TRAPPED = 4;

const CASES = [
  ...["GOOD", "NOTRUST", "FROZEN", "CLAWBACK", "GATED", "FEE", "NOOP", "TRAP"],
  ...["DECIMALS0", "DECIMALS18", "LIAR", "GROWS", "HUGE"],
] as const;
const NAMES = ["issuer", "payer", "good", "bad"] as const;

const roles = new Map<string, assets.Roles>();

beforeAll(async () => {
  const all = CASES.flatMap((id) => NAMES.map((name) => `${id}.${name}`));
  const made = await makeAccounts(net, all);
  for (const id of CASES) {
    const role = (name: (typeof NAMES)[number]) => made[`${id}.${name}`] as Keypair;
    const mine = { issuer: role("issuer"), payer: role("payer") };
    roles.set(id, { ...mine, good: role("good"), bad: role("bad") });
  }
}, 180_000);

/** One token, its people, and a probe: a contract that only holds and pays out. */
async function bench(
  expect: ExpectStatic,
  id: string,
  make: (net: Net, roles: assets.Roles) => Promise<assets.TestAsset>,
) {
  const people = roles.get(id) as assets.Roles;
  const asset = await make(net, people);
  const probe = await deploy(net, probeWasm, people.payer);
  const payer = people.payer.publicKey();
  const good = people.good.publicKey();
  const bad = people.bad.publicKey();
  const token = asset.token;

  const send = (from: Keypair, to: string, amount: bigint) =>
    call(net, token, from, "transfer", { from: from.publicKey(), to, amount });

  return {
    asset,
    people,
    probe,
    payer,
    good,
    bad,
    send,
    /** The contract takes money from the payer. */
    deposit: (amount: bigint) =>
      call(net, probe, people.payer, "pass_on", { token, from: payer, to: probe, amount }),
    /** The contract pays out of what it holds. */
    payOut: (to: string, amount: bigint) =>
      call(net, probe, people.payer, "give", { token, to, amount }),
    async works(result: Promise<CallResult>) {
      expect(await result).toMatchObject({ ok: true });
    },
    async fails(result: Promise<CallResult>, code: number) {
      expect(await result).toMatchObject({ ok: false, code });
    },
    /** Compares the balances of the people named, so a failure shows every number. */
    async balancesAre(expected: Partial<Record<"payer" | "good" | "bad" | "probe", bigint>>) {
      const who = { payer, good, bad, probe };
      const found: Record<string, bigint> = {};
      for (const name of Object.keys(expected) as (keyof typeof who)[]) {
        found[name] = await asset.balance(who[name]);
      }
      expect(found).toEqual(expected);
    },
  };
}

/** `good` spends from the payer's balance with an allowance, sending it to `bad`. */
async function sendByAllowance(
  b: Awaited<ReturnType<typeof bench>>,
  expiryName: "expiration_ledger" | "live_until_ledger",
  amount: bigint,
) {
  const { sequence } = await rpcServer(net).getLatestLedger();
  const { token } = b.asset;
  const approve = { from: b.payer, spender: b.good, amount, [expiryName]: sequence + 1000 };
  await b.works(call(net, token, b.people.payer, "approve", approve));
  const spend = { spender: b.good, from: b.payer, to: b.bad, amount };
  await b.works(call(net, token, b.people.good, "transfer_from", spend));
}

describe.concurrent("each token of the set", { timeout: 420_000 }, () => {
  it("GOOD: nothing strange", async ({ expect }) => {
    const b = await bench(expect, "GOOD", assets.good);
    expect(b.asset.decimals).toBe(7);
    await b.asset.mint(b.payer, 1000n);
    await b.works(b.send(b.people.payer, b.good, 100n));
    await b.works(b.send(b.people.payer, b.bad, 100n));
    await b.works(b.deposit(500n));
    await b.works(b.payOut(b.good, 200n));
    await sendByAllowance(b, "expiration_ledger", 50n);
    await b.asset.startTrouble([b.probe]);
    await b.asset.endTrouble();
    await b.balancesAre({ payer: 250n, good: 300n, bad: 150n, probe: 300n });

    const freeze = { id: b.bad, authorize: false };
    await b.fails(call(net, b.asset.token, b.people.issuer, "set_authorized", freeze), NO_FREEZING);
  });

  it("NOTRUST: only the payee who never opted in cannot be paid", async ({ expect }) => {
    const b = await bench(expect, "NOTRUST", assets.notrust);
    await b.asset.mint(b.payer, 1000n);
    await b.works(b.send(b.people.payer, b.good, 100n));
    await b.fails(b.send(b.people.payer, b.bad, 100n), NO_TRUSTLINE);
    await b.works(b.deposit(500n));
    await b.asset.startTrouble([b.probe]);
    await b.works(b.payOut(b.good, 200n));
    await b.fails(b.payOut(b.bad, 200n), NO_TRUSTLINE);
    await b.balancesAre({ payer: 400n, good: 300n, probe: 300n });

    await b.asset.endTrouble();
    await b.works(b.payOut(b.bad, 200n));
    await b.balancesAre({ bad: 200n, probe: 100n });
  });

  it("FROZEN: only the frozen payee is stopped, and only until thawed", async ({ expect }) => {
    const b = await bench(expect, "FROZEN", assets.frozen);
    await b.asset.mint(b.payer, 1000n);
    await b.works(b.send(b.people.payer, b.bad, 100n));
    await b.works(b.deposit(500n));

    await b.asset.startTrouble([b.probe]);
    await b.fails(b.payOut(b.bad, 200n), NOT_AUTHORISED);
    await b.fails(b.send(b.people.bad, b.good, 1n), NOT_AUTHORISED);
    await b.works(b.payOut(b.good, 200n));
    await b.works(b.send(b.people.payer, b.good, 100n));
    await b.balancesAre({ payer: 300n, good: 300n, bad: 100n, probe: 300n });

    await b.asset.endTrouble();
    await b.works(b.payOut(b.bad, 200n));
    await b.balancesAre({ bad: 300n, probe: 100n });
  });

  it("CLAWBACK: 40% leaves the contract and nobody else", async ({ expect }) => {
    const b = await bench(expect, "CLAWBACK", assets.clawback);
    await b.asset.mint(b.payer, 2000n);
    await b.works(b.deposit(1000n));
    await b.works(b.send(b.people.payer, b.good, 100n));
    await b.works(b.send(b.people.payer, b.bad, 100n));

    await b.asset.startTrouble([b.probe]);
    await b.balancesAre({ payer: 800n, good: 100n, bad: 100n, probe: 600n });
    await b.asset.endTrouble();
    await b.works(b.payOut(b.good, 300n));
    await b.works(b.payOut(b.bad, 300n));
    await b.fails(b.payOut(b.good, 1n), BALANCE_TOO_LOW);
    await b.balancesAre({ good: 400n, bad: 400n, probe: 0n });
  });

  it("GATED: the people can hold it, the contract cannot until approved", async ({ expect }) => {
    const b = await bench(expect, "GATED", assets.gated);
    await b.asset.mint(b.payer, 1000n);
    await b.works(b.send(b.people.payer, b.good, 100n));
    await b.works(b.send(b.people.payer, b.bad, 100n));
    await b.asset.startTrouble([b.probe]);
    await b.fails(b.deposit(500n), NOT_AUTHORISED);
    await b.balancesAre({ payer: 800n, good: 100n, bad: 100n, probe: 0n });

    const approve = { id: b.probe, authorize: true };
    await b.works(call(net, b.asset.token, b.people.issuer, "set_authorized", approve));
    await b.works(b.deposit(500n));
    await b.works(b.payOut(b.good, 200n));
    await b.balancesAre({ payer: 300n, good: 300n, probe: 300n });
  });

  it("FEE: 1% disappears from every transfer", async ({ expect }) => {
    const b = await bench(expect, "FEE", assets.fee);
    await b.asset.mint(b.payer, 1000n);
    await b.works(b.send(b.people.payer, b.good, 100n));
    await b.works(b.send(b.people.payer, b.bad, 100n));
    await b.works(b.deposit(500n));
    await b.balancesAre({ payer: 300n, good: 99n, bad: 99n, probe: 495n });
    await b.works(b.payOut(b.good, 200n));
    await sendByAllowance(b, "live_until_ledger", 100n);
    await b.balancesAre({ payer: 200n, good: 297n, bad: 198n, probe: 295n });
  });

  it("NOOP: says OK and moves nothing", async ({ expect }) => {
    const b = await bench(expect, "NOOP", assets.noop);
    await b.asset.mint(b.payer, 1000n);
    await b.works(b.send(b.people.payer, b.good, 100n));
    await b.works(b.deposit(500n));
    await b.works(b.payOut(b.good, 200n));
    await sendByAllowance(b, "live_until_ledger", 50n);
    await b.balancesAre({ payer: 1000n, good: 0n, bad: 0n, probe: 0n });
  });

  it.for([0, 18])("DECIMALS: %i decimals, nothing lost", async (places, { expect }) => {
    const b = await bench(expect, `DECIMALS${places}`, (n, r) => assets.decimals(n, r, places));
    const amount = 1000n * 10n ** BigInt(places) + 1n;
    const found = await call(net, b.asset.token, b.people.payer, "decimals", {});
    expect(found).toMatchObject({ ok: true, value: places });

    await b.asset.mint(b.payer, 2n * amount);
    await b.works(b.deposit(amount));
    await b.works(b.payOut(b.good, amount / 2n));
    await b.works(b.payOut(b.bad, amount - amount / 2n));
    await b.works(b.send(b.people.payer, b.good, amount));
    const goodNow = amount + amount / 2n;
    await b.balancesAre({ payer: 0n, good: goodNow, bad: amount - amount / 2n, probe: 0n });
  });

  it("TRAP: every transfer crashes during the trouble, and only then", async ({ expect }) => {
    const b = await bench(expect, "TRAP", assets.trap);
    await b.asset.mint(b.payer, 1000n);
    await b.works(b.send(b.people.payer, b.good, 100n));
    await b.works(b.deposit(500n));

    await b.asset.startTrouble([b.probe]);
    await b.fails(b.payOut(b.good, 200n), TRAPPED);
    await b.fails(b.send(b.people.payer, b.good, 100n), TRAPPED);
    await b.balancesAre({ payer: 400n, good: 100n, probe: 500n });

    await b.asset.endTrouble();
    await b.works(b.payOut(b.good, 200n));
    await b.balancesAre({ good: 300n, probe: 300n });
  });

  it("LIAR: says OK and moves nothing during the trouble, and only then", async ({ expect }) => {
    const b = await bench(expect, "LIAR", assets.liar);
    await b.asset.mint(b.payer, 1000n);
    await b.works(b.deposit(500n));

    await b.asset.startTrouble([b.probe]);
    await b.works(b.payOut(b.good, 200n));
    await b.works(b.send(b.people.payer, b.good, 100n));
    await b.balancesAre({ payer: 500n, good: 0n, probe: 500n });

    await b.asset.endTrouble();
    await b.works(b.payOut(b.good, 200n));
    await b.balancesAre({ good: 200n, probe: 300n });
  });

  it("GROWS: the contract's balance grows by a tenth, and nobody else's", async ({ expect }) => {
    const b = await bench(expect, "GROWS", assets.grows);
    await b.asset.mint(b.payer, 1000n);
    await b.works(b.deposit(500n));

    await b.asset.startTrouble([b.probe]);
    await b.balancesAre({ payer: 500n, good: 0n, probe: 550n });
    await b.asset.endTrouble();
    await b.works(b.payOut(b.good, 550n));
    await b.balancesAre({ good: 550n, probe: 0n });
  });

  it("HUGE: 10^35 base units move like any amount", async ({ expect }) => {
    const b = await bench(expect, "HUGE", assets.huge);
    expect(b.asset.decimals).toBe(18);
    const amount = 10n ** 35n;
    await b.asset.mint(b.payer, 2n * amount);
    await b.works(b.deposit(amount));
    await b.works(b.payOut(b.good, amount));
    await b.balancesAre({ payer: amount, good: amount, probe: 0n });
  });
});
