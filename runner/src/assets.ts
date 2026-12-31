// The twelve tokens of the set (sections 2.3 and 5 of BUILD.md), one function for each.
// Every one needs its own issuer, so a run makes new roles for each.
import { readFileSync } from "node:fs";
import {
  Asset,
  AuthClawbackEnabledFlag,
  type AuthFlag,
  AuthRequiredFlag,
  AuthRevocableFlag,
  type Keypair,
  Operation,
} from "@stellar/stellar-sdk";
import { amount } from "./checks.ts";
import { call, deploy, type Net, send } from "./net.ts";

export interface Roles {
  /** Controls the token. Must be new for every asset. */
  issuer: Keypair;
  payer: Keypair;
  good: Keypair;
  bad: Keypair;
  /** Anyone else who may be paid, such as a treasury. They can hold the token from the start. */
  others?: Keypair[];
}

export interface TestAsset {
  /** The address of the token, which is what a contract is handed. */
  token: string;
  decimals: number;
  /** New tokens, in base units, for a person who can hold them or for a contract. */
  mint(to: string, units: bigint): Promise<void>;
  balance(who: string): Promise<bigint>;
  /** After the deposit. `contracts` are the copies of the contract under test. */
  startTrouble(contracts: readonly string[]): Promise<void>;
  /** Before the claim. */
  endTrouble(): Promise<void>;
}

const flags = (...all: number[]) => all.reduce((sum, flag) => sum | flag, 0) as AuthFlag;

export const FLAGS = {
  FROZEN: flags(AuthRevocableFlag),
  CLAWBACK: flags(AuthRevocableFlag, AuthClawbackEnabledFlag),
  GATED: flags(AuthRequiredFlag, AuthRevocableFlag),
};

/** Flags first, then the asset contract. The order matters for clawback. */
export async function makeClassic(net: Net, issuer: Keypair, code: string, set?: AuthFlag) {
  const asset = new Asset(code, issuer.publicKey());
  if (set) await send(net, [Operation.setOptions({ setFlags: set })], [issuer]);
  await send(net, [Operation.createStellarAssetContract({ asset })], [issuer], true);
  return { asset, contractId: asset.contractId(net.networkPassphrase) };
}

/** The same calls work on the built-in asset contract and on OddCoin. */
function handle(net: Net, issuer: Keypair, token: string, decimals: number) {
  /** A step of setting up. A refusal here is a fault in Mintmare, not a result. */
  const must = async (fn: string, args: Record<string, unknown>) => {
    const result = await call(net, token, issuer, fn, args);
    if (!result.ok) throw new Error(`${fn} was refused while setting up: ${result.message}`);
    return result.value;
  };
  const asset: TestAsset = {
    token,
    decimals,
    mint: async (to, amount) => void (await must("mint", { to, amount })),
    balance: async (id) => (await must("balance", { id })) as bigint,
    startTrouble: async () => {},
    endTrouble: async () => {},
  };
  return { asset, must };
}

/** Opens the trustlines in one transaction, approving them too if the asset needs that. */
async function optIn(net: Net, issuer: Keypair, asset: Asset, who: Keypair[], approve = false) {
  const ops = who.map((holder) => Operation.changeTrust({ asset, source: holder.publicKey() }));
  if (approve) {
    for (const holder of who) {
      const trustor = holder.publicKey();
      ops.push(Operation.setTrustLineFlags({ trustor, asset, flags: { authorized: true } }));
    }
  }
  await send(net, ops, [issuer, ...who]);
}

/** A real Stellar asset with its built-in contract, which has 7 decimals. */
async function classic(net: Net, issuer: Keypair, code: string, set?: AuthFlag) {
  const { asset, contractId } = await makeClassic(net, issuer, code, set);
  return { classicAsset: asset, ...handle(net, issuer, contractId, 7) };
}

export async function good(net: Net, roles: Roles): Promise<TestAsset> {
  const { issuer, payer, good, bad, others = [] } = roles;
  const made = await classic(net, issuer, "GOOD");
  await optIn(net, issuer, made.classicAsset, [payer, good, bad, ...others]);
  return made.asset;
}

/** `bad` opts in only when the trouble ends. */
export async function notrust(net: Net, roles: Roles): Promise<TestAsset> {
  const { issuer, payer, good, bad, others = [] } = roles;
  const made = await classic(net, issuer, "NOTRUST");
  await optIn(net, issuer, made.classicAsset, [payer, good, ...others]);
  return { ...made.asset, endTrouble: () => optIn(net, issuer, made.classicAsset, [bad]) };
}

async function freezing(net: Net, roles: Roles, who: Keypair): Promise<TestAsset> {
  const { issuer, payer, good, bad, others = [] } = roles;
  const made = await classic(net, issuer, "FROZEN", FLAGS.FROZEN);
  await optIn(net, issuer, made.classicAsset, [payer, good, bad, ...others]);
  const authorise = async (authorize: boolean) =>
    void (await made.must("set_authorized", { id: who.publicKey(), authorize }));
  return { ...made.asset, startTrouble: () => authorise(false), endTrouble: () => authorise(true) };
}

export const frozen = (net: Net, roles: Roles) => freezing(net, roles, roles.bad);

/** For `REFUND-FROZEN`: the one frozen after the deposit is the payer. */
export const payerFrozen = (net: Net, roles: Roles) => freezing(net, roles, roles.payer);

/** For `REFUND-NOTRUST`: the payer closes their trustline after the deposit, and reopens it later. */
export async function payerNotrust(net: Net, roles: Roles): Promise<TestAsset> {
  const { issuer, payer, good, bad, others = [] } = roles;
  const made = await classic(net, issuer, "NOTRUST");
  const asset = made.classicAsset;
  await optIn(net, issuer, asset, [payer, good, bad, ...others]);
  const source = payer.publicKey();
  return {
    ...made.asset,
    startTrouble: async () => {
      // Only an empty trustline can be closed, so what the payer has left goes back to the issuer.
      const left = await made.asset.balance(source);
      const close = Operation.changeTrust({ asset, limit: "0", source });
      const back = { destination: issuer.publicKey(), asset, amount: amount(left, 7), source };
      await send(net, left > 0n ? [Operation.payment(back), close] : [close], [payer]);
    },
    endTrouble: () => optIn(net, issuer, asset, [payer]),
  };
}

/** The issuer takes 40% of what each contract holds. That cannot be undone. */
export async function clawback(net: Net, roles: Roles): Promise<TestAsset> {
  const { issuer, payer, good, bad, others = [] } = roles;
  const made = await classic(net, issuer, "CLAWBACK", FLAGS.CLAWBACK);
  await optIn(net, issuer, made.classicAsset, [payer, good, bad, ...others]);
  return {
    ...made.asset,
    startTrouble: async (contracts) => {
      for (const from of contracts) {
        const amount = ((await made.asset.balance(from)) * 40n) / 100n;
        await made.must("clawback", { from, amount });
      }
    },
  };
}

/** The people are approved. The contract under test is not. */
export async function gated(net: Net, roles: Roles): Promise<TestAsset> {
  const { issuer, payer, good, bad, others = [] } = roles;
  const made = await classic(net, issuer, "GATED", FLAGS.GATED);
  await optIn(net, issuer, made.classicAsset, [payer, good, bad, ...others], true);
  return made.asset;
}

export type Behaviour = { tag: "Normal" | "Noop" | "Trap" } | { tag: "Fee"; values: [number] };

const oddCoinWasm = () => readFileSync(new URL("../wasm/oddcoin.wasm", import.meta.url));

async function oddCoin(
  net: Net,
  issuer: Keypair,
  symbol: string,
  behaviour: Behaviour,
  decimals = 7,
) {
  const token = await deploy(net, oddCoinWasm(), issuer, {
    admin: issuer.publicKey(),
    symbol,
    decimals,
    behaviour,
  });
  return handle(net, issuer, token, decimals);
}

/** 1% of every transfer disappears. */
export async function fee(net: Net, { issuer }: Roles): Promise<TestAsset> {
  return (await oddCoin(net, issuer, "FEE", { tag: "Fee", values: [100] })).asset;
}

export async function noop(net: Net, { issuer }: Roles): Promise<TestAsset> {
  return (await oddCoin(net, issuer, "NOOP", { tag: "Noop" })).asset;
}

/** A normal token with an unusual number of decimals. The set uses 0, then 18. */
export async function decimals(net: Net, { issuer }: Roles, places: number): Promise<TestAsset> {
  return (await oddCoin(net, issuer, "DECIMALS", { tag: "Normal" }, places)).asset;
}

/** Normal until the trouble starts, then `tag`, then normal again. */
async function turns(net: Net, issuer: Keypair, symbol: string, tag: "Noop" | "Trap") {
  const made = await oddCoin(net, issuer, symbol, { tag: "Normal" });
  const behave = async (behaviour: Behaviour) =>
    void (await made.must("set_behaviour", { behaviour }));
  return {
    ...made.asset,
    startTrouble: () => behave({ tag }),
    endTrouble: () => behave({ tag: "Normal" }),
  };
}

export const trap = (net: Net, { issuer }: Roles) => turns(net, issuer, "TRAP", "Trap");

export const liar = (net: Net, { issuer }: Roles) => turns(net, issuer, "LIAR", "Noop");

/** What each contract holds grows by a tenth, with no transfer. */
export async function grows(net: Net, { issuer }: Roles): Promise<TestAsset> {
  const { asset } = await oddCoin(net, issuer, "GROWS", { tag: "Normal" });
  return {
    ...asset,
    startTrouble: async (contracts) => {
      for (const to of contracts) await asset.mint(to, (await asset.balance(to)) / 10n);
    },
  };
}

/** A normal token with 18 decimals. What makes it HUGE is the deposit. */
export async function huge(net: Net, { issuer }: Roles): Promise<TestAsset> {
  return (await oddCoin(net, issuer, "HUGE", { tag: "Normal" }, 18)).asset;
}
