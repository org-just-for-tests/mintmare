// The shared public set on testnet (section 8.4 of BUILD.md): ten tokens, with Desk as their admin.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { Asset, type AuthFlag, Keypair, Operation, StrKey } from "@stellar/stellar-sdk";
import { fundFromFaucet } from "./accounts.ts";
import { type Behaviour, FLAGS } from "./assets.ts";
import {
  accountKey,
  call,
  codeKey,
  contractIdFor,
  contractKey,
  deployCopy,
  extend,
  lookUp,
  type Net,
  restore,
  send,
  upload,
} from "./net.ts";

/** How long every contract of the set is kept alive for, from each run. */
const DAYS_ALIVE = 90;
const LEDGERS_PER_DAY = (24 * 60 * 60) / 5;

/** Real Stellar assets with their built-in contract, each with its own issuer. */
const ASSETS: { name: string; flags?: AuthFlag }[] = [
  { name: "GOOD" },
  { name: "NOTRUST" },
  { name: "FROZEN", flags: FLAGS.FROZEN },
  { name: "CLAWBACK", flags: FLAGS.CLAWBACK },
  { name: "GATED", flags: FLAGS.GATED },
];

const ODDCOINS: { name: string; symbol: string; decimals: number; behaviour: Behaviour }[] = [
  { name: "FEE", symbol: "FEE", decimals: 7, behaviour: { tag: "Fee", values: [100] } },
  { name: "NOOP", symbol: "NOOP", decimals: 7, behaviour: { tag: "Noop" } },
  { name: "DECIMALS0", symbol: "DECIMALS", decimals: 0, behaviour: { tag: "Normal" } },
  { name: "DECIMALS18", symbol: "DECIMALS", decimals: 18, behaviour: { tag: "Normal" } },
  { name: "TRAP", symbol: "TRAP", decimals: 7, behaviour: { tag: "Normal" } },
];

/** `shared/registry.json`. It holds addresses only, never a key. */
export interface Registry {
  network: "testnet";
  deployer: string;
  desk: string;
  tokens: Record<string, { address: string; decimals: number; asset?: string }>;
}

const digest = (text: string) => createHash("sha256").update(text).digest();
export const saltFor = (name: string) => digest(`mintmare:${name}`);
const issuerFor = (secret: string, name: string) =>
  Keypair.fromRawEd25519Seed(digest(`${secret}:${name}`));

/** Every address of the set follows from the secret, so a testnet reset does not change them. */
export function plan(net: Net, secret: string): Registry {
  const deployer = Keypair.fromSecret(secret).publicKey();
  const tokens: Registry["tokens"] = {};
  for (const { name } of ASSETS) {
    const asset = new Asset(name, issuerFor(secret, name).publicKey());
    tokens[name] = {
      address: asset.contractId(net.networkPassphrase),
      decimals: 7,
      asset: `${name}:${asset.getIssuer()}`,
    };
  }
  for (const { name, decimals } of ODDCOINS) {
    tokens[name] = { address: contractIdFor(net, deployer, saltFor(name)), decimals };
  }
  return {
    network: "testnet",
    deployer,
    desk: contractIdFor(net, deployer, saltFor("Desk")),
    tokens,
  };
}

export const newSecret = () => Keypair.random().secret();
export const isSecret = (text: string) => StrKey.isValidEd25519SecretSeed(text);

const wasmFile = (name: string) => readFileSync(new URL(`../wasm/${name}`, import.meta.url));

const exists = async (net: Net, publicKey: string) =>
  (await lookUp(net, [accountKey(publicKey)]))[0]?.state === "live";

/** The contracts that are not there, and the built-in assets that Desk does not control yet. */
async function missing(net: Net, set: Registry, reader: Keypair): Promise<string[]> {
  const all = [["Desk", set.desk], ...Object.entries(set.tokens).map(([n, t]) => [n, t.address])];
  const entries = await lookUp(
    net,
    all.map(([, address]) => contractKey(address as string)),
  );
  const names: string[] = [];
  for (const [index, [name, address]] of all.entries()) {
    if (entries[index]?.state === "missing") names.push(name as string);
    else if (set.tokens[name as string]?.asset) {
      const admin = await call(net, address as string, reader, "admin", {});
      if (!admin.ok || admin.value !== set.desk) names.push(name as string);
    }
  }
  return names;
}

/** Creates whatever of the set is not there. Safe to run again after stopping half way. */
async function create(
  net: Net,
  secret: string,
  set: Registry,
  names: readonly string[],
  say: (text: string) => void,
): Promise<void> {
  const deployer = Keypair.fromSecret(secret);
  if (!(await exists(net, deployer.publicKey()))) await fundFromFaucet(net, deployer.publicKey());

  const deploy = async (
    name: string,
    file: string,
    args: Record<string, unknown> | null,
    expected: string,
  ) => {
    say(`deploying ${name}`);
    const wasmHash = await upload(net, wasmFile(file), deployer);
    const address = await deployCopy(net, wasmHash, deployer, args, saltFor(name));
    if (address !== expected) throw new Error(`${name} is at ${address}, not ${expected}`);
  };

  if (names.includes("Desk")) await deploy("Desk", "desk.wasm", null, set.desk);

  for (const { name, flags } of ASSETS.filter((one) => names.includes(one.name))) {
    say(`making ${name}`);
    const issuer = issuerFor(secret, name);
    const publicKey = issuer.publicKey();
    const address = set.tokens[name]?.address as string;
    if (!(await exists(net, publicKey))) {
      const open = Operation.createAccount({ destination: publicKey, startingBalance: "100" });
      await send(net, [open], [deployer]);
    }
    if ((await lookUp(net, [contractKey(address)]))[0]?.state === "missing") {
      // Flags first: clawback only reaches trustlines opened after the flag is set.
      if (flags) await send(net, [Operation.setOptions({ setFlags: flags })], [issuer]);
      const asset = new Asset(name, publicKey);
      await send(net, [Operation.createStellarAssetContract({ asset })], [issuer], true);
    }
    const done = await call(net, address, issuer, "set_admin", { new_admin: set.desk });
    if (!done.ok) throw new Error(`set_admin of ${name} was refused: ${done.message}`);
  }

  for (const { name, symbol, decimals, behaviour } of ODDCOINS) {
    if (!names.includes(name)) continue;
    const args = { admin: set.desk, symbol, decimals, behaviour };
    await deploy(name, "oddcoin.wasm", args, set.tokens[name]?.address as string);
  }
}

/** Restores anything archived and pushes back the day every contract and its code would expire. */
async function keepAlive(net: Net, set: Registry, payer: Keypair): Promise<void> {
  const addresses = [set.desk, ...Object.values(set.tokens).map((token) => token.address)];
  const contracts = await lookUp(net, addresses.map(contractKey));
  const hashes = new Map(
    contracts.flatMap(({ wasmHash }) =>
      wasmHash ? [[Buffer.from(wasmHash).toString("hex"), wasmHash] as const] : [],
    ),
  );
  const code = await lookUp(net, [...hashes.values()].map(codeKey));
  const all = [...contracts, ...code];
  const archived = all.filter((entry) => entry.state === "archived").map((entry) => entry.key);
  if (archived.length > 0) await restore(net, archived, payer);
  const keys = all.map((entry) => entry.key);
  await extend(net, keys, DAYS_ALIVE * LEDGERS_PER_DAY, payer);
}

/**
 * Makes the set if any of it is gone, then keeps it alive. The secret is needed only to make
 * something: anyone can check the set and pay for its lifetime.
 */
export async function keepSharedSet(
  net: Net,
  registry: Registry | undefined,
  secret: string | undefined,
  say: (text: string) => void,
): Promise<Registry> {
  const set = secret ? plan(net, secret) : registry;
  if (!set) throw new Error("there is no registry.json and no secret, so there is no set yet");
  if (registry && registry.deployer !== set.deployer) {
    throw new Error("this secret did not make the set in registry.json");
  }
  const helper = Keypair.random();
  await fundFromFaucet(net, helper.publicKey());
  say("checking the set");
  const names = await missing(net, set, helper);
  if (names.length > 0) {
    if (!secret) {
      throw new Error(`missing: ${names.join(", ")}. Set MINTMARE_SHARED_SECRET to deploy again.`);
    }
    await create(net, secret, set, names, say);
    const still = await missing(net, set, helper);
    if (still.length > 0) throw new Error(`still missing: ${still.join(", ")}`);
  }
  say(`keeping it alive for ${DAYS_ALIVE} days`);
  await keepAlive(net, set, helper);
  return set;
}
