// `mintmare run`: every token of the set against one contract.
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { Keypair } from "@stellar/stellar-sdk";
import { makeAccounts } from "./accounts.ts";
import { type Adapter, AdapterError, loadAdapter } from "./adapter.ts";
import * as assets from "./assets.ts";
import { type Control, judge, merge, verdictOf } from "./checks.ts";
import {
  type Chain,
  type Lane,
  PEOPLE,
  type People,
  type Plan,
  payeesNamed,
  runLane,
} from "./lane.ts";
import {
  call,
  deployCopy,
  LOCAL,
  type Net,
  NetworkError,
  rpcServer,
  TESTNET,
  upload,
} from "./net.ts";
import { exitCode, jsonText, type Outcome, type Report, type Row } from "./report.ts";
import { isRefund, REFUNDS, type RowId, SET } from "./set.ts";

const AT_ONCE = 3;
const FOLDER = ".mintmare";

/** DECIMALS is two lanes: 0 decimals, then 18. */
function plansFor(id: RowId): { label: string; id: RowId; places?: number }[] {
  if (id !== "DECIMALS") return [{ label: id, id }];
  return [0, 18].map((places) => ({ label: `${id}${places}`, id, places }));
}

interface Done {
  places: number | undefined;
  lane?: Lane;
  error?: string;
  network?: boolean;
}

function row(id: RowId, done: Done[], control: Control | undefined, link: string): Row {
  const findings = done.flatMap(({ lane, places }) => {
    if (!lane) return [];
    const found = judge(lane.record, control);
    if (places === undefined) return found;
    return found.map((one) => {
      const detail = one.detail && `${one.detail} (${places} decimals)`;
      return { ...one, detail };
    });
  });
  const failed = done.find((one) => one.error !== undefined);
  const calls = done.flatMap(({ lane, places }) =>
    (lane?.sent ?? []).map((sent) => ({
      ...sent,
      ...(places !== undefined && { decimals: places }),
      ...(sent.hash && link && { link: `${link}${sent.hash}` }),
    })),
  );
  const once = merge(findings);
  return {
    id,
    // A lane that could not be finished is never called a FAIL.
    verdict: failed ? "ERROR" : verdictOf(once),
    findings: once,
    ...(failed && { error: failed.error, network: failed.network ?? false }),
    contracts: done.flatMap(({ lane }) => lane?.contracts ?? []),
    calls,
  };
}

/** Runs GOOD first, then the rest a few at a time. */
export async function runSet(
  adapter: Adapter,
  chain: Chain,
  ids: RowId[],
  people: (label: string) => People,
  progress: (text: string) => void,
  link = "",
): Promise<Outcome> {
  const lane = async (plan: { label: string; id: RowId; places?: number }): Promise<Done> => {
    const full: Plan = {
      id: plan.id,
      people: people(plan.label),
      ...(plan.places !== undefined && { places: plan.places }),
    };
    try {
      const result = await runLane(chain, adapter, full);
      progress(`${plan.label} done`);
      return { places: plan.places, lane: result };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      progress(`${plan.label} could not be finished`);
      return { places: plan.places, error: reason, network: error instanceof NetworkError };
    }
  };

  const [control] = await Promise.all(plansFor("GOOD").map(lane));
  const good = row("GOOD", control ? [control] : [], undefined, link);
  const deployments = (all: Done[]) =>
    all.reduce((sum, one) => sum + (one.lane?.contracts.length ?? 0), 0);
  const first = control?.lane?.record;
  // A skipped K1 is allowed: the contract may have no way to say what it holds.
  const passed = good.verdict === "PASS" || good.verdict === "NOTE";
  if (!first || !passed) {
    return {
      rows: [good],
      controlPassed: false,
      deployments: deployments(control ? [control] : []),
    };
  }

  const paid = Object.fromEntries(first.copies.map((one) => [one.copy, one.total]));
  const normal: Control = { deposit: first.copies[0]?.deposit ?? 0n, paid };

  const waiting = ids.filter((id) => id !== "GOOD").flatMap(plansFor);
  const finished = new Map<string, Done>();
  const queue = [...waiting];
  const worker = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      finished.set(next.label, await lane(next));
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, worker));

  // The refund rows are compared with what the payer got back with no trouble.
  const asked = finished.get("REFUND")?.lane?.record.copies[0];
  const refunded = asked && { deposit: asked.deposit, paid: {}, returned: asked.returned };
  const controlOf = (id: RowId) => {
    if (!isRefund(id)) return normal;
    return id === "REFUND" ? undefined : refunded;
  };
  const rows = ids
    .filter((id) => id !== "GOOD")
    .map((id) => {
      const done = plansFor(id).flatMap((plan) => finished.get(plan.label) ?? []);
      return row(id, done, controlOf(id), link);
    });
  const refund = rows.find((found) => found.id === "REFUND");
  const broken = refund !== undefined && refund.verdict !== "PASS";
  // An ERROR says nothing about the contract, so it must not be reported as a refund that fails.
  const why = refund?.verdict === "ERROR" ? "unfinished" : "failed";
  const refunds = adapter.refund ? (broken ? why : undefined) : "untested";
  return {
    rows: [good, ...rows.filter((found) => !broken || !isRefund(found.id) || found === refund)],
    controlPassed: true,
    ...(refunds && { refunds }),
    deployments: deployments([...(control ? [control] : []), ...finished.values()]),
  };
}

export interface Options {
  config: string;
  only?: string[];
  network: "testnet" | "local";
  rpc?: string;
  keep: boolean;
  version: string;
}

/**
 * The rows to run, in order. GOOD always runs. The refund rows run when the adapter has [refund],
 * and `REFUND` runs whenever one of the others does, because they are compared with it.
 */
export function chosen(only: string[] | undefined, refunds = false): RowId[] {
  const tokens: RowId[] = SET.map((entry) => entry.id);
  const all: RowId[] = [...tokens, ...REFUNDS.map((entry) => entry.id)];
  if (!only) return refunds ? all : tokens;
  const wanted = only.map((name) => name.trim().toUpperCase()).filter(Boolean);
  const unknown = wanted.filter((name) => !all.includes(name as RowId));
  if (unknown.length > 0) {
    const known = `The set is ${all.join(", ")}.`;
    throw new AdapterError([`--only: there is no ${unknown.join(", ")}. ${known}`]);
  }
  const asked = all.filter((id) => wanted.includes(id));
  const back = asked.filter(isRefund);
  if (back.length > 0 && !refunds) {
    throw new AdapterError([`--only: ${back.join(", ")} needs [refund] in the adapter.`]);
  }
  const controls: RowId[] = back.length > 0 ? ["GOOD", "REFUND"] : ["GOOD"];
  return all.filter((id) => controls.includes(id) || asked.includes(id));
}

const MAKERS: Record<
  RowId,
  (net: Net, roles: assets.Roles, places: number) => Promise<assets.TestAsset>
> = {
  GOOD: assets.good,
  NOTRUST: assets.notrust,
  FROZEN: assets.frozen,
  CLAWBACK: assets.clawback,
  GATED: assets.gated,
  FEE: assets.fee,
  NOOP: assets.noop,
  DECIMALS: assets.decimals,
  TRAP: assets.trap,
  LIAR: assets.liar,
  GROWS: assets.grows,
  HUGE: assets.huge,
  REFUND: assets.good,
  "REFUND-FROZEN": assets.payerFrozen,
  "REFUND-NOTRUST": assets.payerNotrust,
};

/** Keys go to a folder git ignores, only when asked for, and are never printed. */
function keepKeys(accounts: Record<string, Keypair>): void {
  const keys = Object.fromEntries(
    Object.entries(accounts).map(([name, key]) => [
      name,
      { address: key.publicKey(), secret: key.secret() },
    ]),
  );
  writeFileSync(join(FOLDER, "keys.json"), `${JSON.stringify(keys, null, 2)}\n`, { mode: 0o600 });
}

export async function run(options: Options, progress: (text: string) => void): Promise<Report> {
  const started = Date.now();
  const adapter = loadAdapter(options.config);
  if (payeesNamed(adapter).length === 0) {
    throw new AdapterError(["the adapter never names who is paid, with {first} or {second}."]);
  }
  const ids = chosen(options.only, adapter.refund !== undefined);
  const base = options.network === "local" ? LOCAL : TESTNET;
  const net: Net = options.rpc ? { ...base, rpcUrl: options.rpc } : base;

  const found = await rpcServer(net)
    .getNetwork()
    .catch((error: unknown) => {
      const reason = error instanceof Error ? error.message : String(error);
      throw new NetworkError(`cannot reach ${net.rpcUrl}: ${reason}`);
    });
  if (found.passphrase !== net.networkPassphrase) {
    throw new AdapterError([`${net.rpcUrl} is not the ${options.network} network.`]);
  }

  const labels = ids.flatMap(plansFor).map((plan) => plan.label);
  progress(`making accounts on ${options.network}`);
  const names = labels.flatMap((label) => PEOPLE.map((person) => `${label}.${person}`));
  // The first call of a contract may pay months of rent for its code, and GOOD makes that call.
  const accounts = await makeAccounts(net, names, (name) =>
    name.startsWith("GOOD.") ? "500" : "50",
  );
  const people = (label: string) =>
    Object.fromEntries(PEOPLE.map((person) => [person, accounts[`${label}.${person}`]])) as People;

  mkdirSync(FOLDER, { recursive: true });
  writeFileSync(join(FOLDER, ".gitignore"), "*\n");
  if (options.keep) keepKeys(accounts);

  progress("uploading your contract");
  const hash = await upload(net, adapter.bytes, people("GOOD").admin);
  const chain: Chain = {
    asset: (id, roles, places) => MAKERS[id](net, roles, places),
    deploy: (admin, args) => deployCopy(net, hash, admin, args),
    call: (contractId, signer, fn, args, others) => call(net, contractId, signer, fn, args, others),
  };
  const link = options.network === "testnet" ? "https://stellar.expert/explorer/testnet/tx/" : "";
  const outcome = await runSet(adapter, chain, ids, people, progress, link);

  const report: Report = {
    ...outcome,
    version: options.version,
    network: options.network,
    contract: {
      file: basename(adapter.wasm),
      sha256: createHash("sha256").update(adapter.bytes).digest("hex"),
    },
    seconds: Math.round((Date.now() - started) / 1000),
    exitCode: exitCode(outcome),
  };
  writeFileSync(join(FOLDER, "report.json"), `${jsonText(report)}\n`);
  return report;
}
