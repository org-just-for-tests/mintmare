// One token from start to finish (section 9.3). It records what happened and judges nothing.
import type { Keypair } from "@stellar/stellar-sdk";
import type { Step, Values } from "./adapter.ts";
import { ACTORS, type Actor, type Adapter, fillArgs, filler, unwrapped } from "./adapter.ts";
import type { Roles, TestAsset } from "./assets.ts";
import type { Copy, CopyRecord, LaneRecord, Payee, Refusal } from "./checks.ts";
import { SettingError } from "./coerce.ts";
import { type CallResult, ContractFailure, NetworkError } from "./net.ts";
import { HUGE_DEPOSIT, isRefund, type RowId } from "./set.ts";

/** What a lane needs from the network, so that a test can stand in for it. */
export interface Chain {
  asset(id: RowId, roles: Roles, places: number): Promise<TestAsset>;
  /** One fresh copy of the contract under test. A refusal by its constructor is thrown. */
  deploy(admin: Keypair, args: Record<string, unknown> | null): Promise<string>;
  call(
    contractId: string,
    signer: Keypair,
    fn: string,
    args: Record<string, unknown>,
    others: readonly Keypair[],
  ): Promise<CallResult>;
  /** How to wait before a refund. Only a test gives its own. */
  sleep?(ms: number): Promise<unknown>;
}

export const PEOPLE = [
  "issuer",
  "payer",
  "admin",
  "good",
  "bad",
  "extra1",
  "extra2",
  "extra3",
  "extra4",
] as const;
export type People = Record<(typeof PEOPLE)[number], Keypair>;

export interface Plan {
  id: RowId;
  /** Only for DECIMALS: 0, then 18. */
  places?: number;
  people: People;
}

/** Every call made, for the report. */
export interface Sent {
  copy: Copy;
  step: string;
  fn: string;
  ok: boolean;
  code?: number;
  hash?: string;
}

export interface Lane {
  record: LaneRecord;
  sent: Sent[];
  contracts: string[];
}

const stepsOf = (adapter: Adapter) =>
  [...adapter.setup, adapter.deposit, adapter.payout, adapter.claim].filter((one) => !!one);

/** Which of `{first}` and `{second}` the adapter uses decides whether there are two payees. */
export function payeesNamed(adapter: Adapter): ("first" | "second")[] {
  const text = JSON.stringify(
    [adapter.constructorArgs, ...stepsOf(adapter).map((one) => [one.args, one.as])],
    (_, value) => (typeof value === "bigint" ? `${value}` : value),
  );
  return (["first", "second"] as const).filter(
    (name) => text.includes(`"{${name}}"`) || text.includes(`"${name}"`),
  );
}

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** Reading changes nothing, so a read that got no answer is simply asked again. */
async function again<T>(read: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await read();
    } catch (error) {
      if (!(error instanceof NetworkError) || attempt === 3) throw error;
      await pause(2000 * attempt);
    }
  }
}

type Claimer = Payee | "payer";

const NO_TRUSTLINE = 13;
/** Added to a refund's `wait`: ledger time runs a few seconds behind, and clocks differ. */
const SLACK_SECONDS = 10;

interface Snapshot {
  payer: bigint;
  good: bigint;
  bad: bigint;
  contract: bigint;
  books: bigint | undefined;
}

interface CopyState {
  name: Copy;
  id: string;
  first: Payee;
  second: Payee;
  saved: Map<string, { type: Parameters<typeof unwrapped>[0]; value: unknown }>;
}

export async function runLane(chain: Chain, adapter: Adapter, plan: Plan): Promise<Lane> {
  const { people, id } = plan;
  const refunding = isRefund(id) ? adapter.refund : undefined;
  const wait = Number(refunding?.wait ?? 0);
  const named = payeesNamed(adapter);
  const payees: Payee[] = named.length === 2 ? ["good", "bad"] : ["bad"];
  const others = [people.admin, people.extra1, people.extra2, people.extra3, people.extra4];
  const asset = await chain.asset(id, { ...people, others }, plan.places ?? 0);

  let deposit = BigInt(adapter.amount) * 10n ** BigInt(asset.decimals);
  if (id === "DECIMALS" && deposit % 2n === 0n) deposit += 1n;
  if (id === "HUGE") deposit = HUGE_DEPOSIT;
  let minted = 2n * deposit;
  await asset.mint(people.payer.publicKey(), minted);

  const sent: Sent[] = [];
  const keys = PEOPLE.filter((name) => name !== "issuer").map((name) => people[name]);

  const balance = async (who: string) => {
    const read = await again(() =>
      chain.call(asset.token, people.issuer, "balance", { id: who }, []),
    );
    if (read.ok) return read.value as bigint;
    // An account that has not opted in holds nothing.
    if (read.code === NO_TRUSTLINE) return 0n;
    throw new Error(`could not read a balance: ${read.message}`);
  };

  const addresses = (copy: CopyState, claimer: Claimer | undefined) => {
    // A contract that pays one person pays `bad`, the one who gets the trouble.
    const first = payees.length === 2 ? copy.first : "bad";
    const second = payees.length === 2 ? copy.second : "bad";
    const keyOf: Record<Actor, Keypair> = {
      payer: people.payer,
      admin: people.admin,
      first: people[first],
      second: people[second],
      claimer: people[claimer ?? "bad"],
      extra1: people.extra1,
      extra2: people.extra2,
      extra3: people.extra3,
      extra4: people.extra4,
    };
    return keyOf;
  };

  const values = (copy: CopyState, claimer?: Claimer): Values => {
    const keyOf = addresses(copy, claimer);
    return {
      token: asset.token,
      contract: copy.id,
      actors: Object.fromEntries(
        ACTORS.map((actor) => [actor, keyOf[actor].publicKey()]),
      ) as Values["actors"],
      amount: deposit,
      now: BigInt(Math.floor(Date.now() / 1000)),
      deadline: BigInt(Math.floor(Date.now() / 1000) + (wait || 3600)),
      saved: copy.saved,
    };
  };

  const books = async (copy: CopyState): Promise<bigint | undefined> => {
    const read = adapter.books;
    if (!read) return undefined;
    const args = fillArgs(adapter.spec, read.fn, read.args, filler(adapter.spec, values(copy)));
    const found = await again(() => chain.call(copy.id, people.payer, read.fn, args, []));
    if (!found.ok) throw new Error(`the books could not be read: ${read.fn} failed`);
    const value =
      read.pick === undefined
        ? found.value
        : (found.value as Record<string, unknown>)[`${read.pick}`];
    if (typeof value === "bigint" || typeof value === "number") return BigInt(value);
    throw new Error(`the books could not be read: ${read.fn} gave no number`);
  };

  /** `withBooks` is false before the deposit, when a contract may have nothing to report. */
  const snapshot = async (copy: CopyState, withBooks: boolean): Promise<Snapshot> => {
    const [payer, good, bad, contract, recorded] = await Promise.all([
      balance(people.payer.publicKey()),
      balance(people.good.publicKey()),
      balance(people.bad.publicKey()),
      balance(copy.id),
      withBooks ? books(copy) : undefined,
    ]);
    return { payer, good, bad, contract, books: recorded };
  };

  const difference = (before: Snapshot, after: Snapshot) => {
    const names = ["payer", "good", "bad", "contract", "books"] as const;
    const moved = names.find((name) => before[name] !== after[name]);
    if (!moved) return undefined;
    const what = moved === "books" ? "the books" : `the balance of ${moved}`;
    return `${what} went from ${before[moved]} to ${after[moved]} base units`;
  };

  /**
   * A contract whose amounts are too small a type cannot be told about a HUGE deposit. That is a
   * refusal before any call. Any other setting that does not fit is the adapter's mistake.
   */
  const unfit = (error: unknown, step: string): Refusal => {
    if (id !== "HUGE" || !(error instanceof SettingError)) throw error;
    return { step, code: undefined, byContract: true, changed: undefined, tooLarge: true };
  };

  /** Makes one call from the adapter, and reads the balances on both sides of it. */
  const attempt = async (
    copy: CopyState,
    record: CopyRecord,
    label: string,
    step: Step,
    funded: boolean,
    claimer?: Claimer,
  ) => {
    const current = values(copy, claimer);
    const signer = addresses(copy, claimer)[step.as];
    const before = await snapshot(copy, funded);
    let args: Record<string, unknown>;
    try {
      args = fillArgs(adapter.spec, step.fn, step.args, filler(adapter.spec, current));
    } catch (error) {
      record.refusals.push(unfit(error, label));
      return { ok: false, before, after: before };
    }
    const result = await chain.call(copy.id, signer, step.fn, args, keys);
    const entry: Sent = { copy: copy.name, step: label, fn: step.fn, ok: result.ok };
    sent.push(entry);
    if (result.ok) {
      if (result.hash) entry.hash = result.hash;
      const output = adapter.spec.getFunc(step.fn).outputs[0];
      if (step.save && output) {
        copy.saved.set(step.save, { type: unwrapped(output), value: result.value });
      }
      // Before the deposit is over, a contract may have no books to read.
      return { ok: true, before, after: await snapshot(copy, funded || label === "deposit") };
    }
    if (result.code !== undefined) entry.code = result.code;
    const after = await snapshot(copy, funded);
    const refusal: Refusal = {
      step: label,
      code: result.code,
      byContract: result.raisedBy === copy.id,
      changed: difference(before, after),
    };
    record.refusals.push(refusal);
    return { ok: false, before, after };
  };

  // Step 3: copy A pays `good` first, copy B pays `bad` first.
  const orders: [Copy, Payee, Payee][] = [["A", "good", "bad"]];
  // A refund has only the payer to pay, so one copy is enough.
  if (payees.length === 2 && !isRefund(id)) orders.push(["B", "bad", "good"]);

  const copies: { state: CopyState; record: CopyRecord }[] = [];
  for (const [name, first, second] of orders) {
    const state: CopyState = { name, id: "", first, second, saved: new Map() };
    const record: CopyRecord = {
      copy: name,
      deposit,
      refused: undefined,
      received: 0n,
      books: undefined,
      shortfall: 0n,
      during: { good: 0n, bad: 0n },
      total: { good: 0n, bad: 0n },
      returned: 0n,
      grown: 0n,
      held: 0n,
      refusals: [],
    };
    copies.push({ state, record });
    let made: Record<string, unknown> | null = null;
    try {
      made = adapter.spec.funcs().some((fn) => fn.name.toString() === "__constructor")
        ? fillArgs(
            adapter.spec,
            "__constructor",
            adapter.constructorArgs,
            filler(adapter.spec, values(state), ["contract", "claimer"]),
          )
        : null;
    } catch (error) {
      record.refused = unfit(error, "the constructor");
      record.refusals.push(record.refused);
      continue;
    }
    try {
      state.id = await chain.deploy(people.admin, made);
    } catch (error) {
      // A constructor may look at the token and refuse it. That is an answer, not a fault.
      if (!(error instanceof ContractFailure)) throw error;
      const byContract = error.raisedBy !== asset.token;
      record.refused = {
        step: "the constructor",
        code: error.code,
        byContract,
        changed: undefined,
      };
      record.refusals.push(record.refused);
      continue;
    }
    for (const [i, step] of adapter.setup.entries()) {
      if ((await attempt(state, record, `setup[${i}]`, step, false)).ok) continue;
      record.refused = record.refusals.at(-1);
      break;
    }
  }

  // Step 4: the deposit.
  for (const { state, record } of copies) {
    if (record.refused) continue;
    const made = await attempt(state, record, "deposit", adapter.deposit, false);
    if (made.ok) {
      record.received = made.after.contract - made.before.contract;
      record.books = made.after.books;
    } else record.refused = record.refusals.at(-1);
  }
  const funded = copies.filter(({ record }) => !record.refused);
  const deposited = Date.now();

  // Step 5: the trouble starts.
  if (funded.length > 0) {
    await asset.startTrouble(funded.map(({ state }) => state.id));
    for (const { state, record } of funded) {
      const now = await snapshot(state, true);
      const short = (now.books ?? record.received) - now.contract;
      record.shortfall = short > 0n ? short : 0n;
      // What a balance grew by was made too, so it counts towards what may be paid out.
      if (id === "GROWS") {
        record.grown = now.contract - record.received;
        minted += record.grown;
      }
    }
  }

  /** Runs a step and adds what reached each payee to the record. */
  const paying = async (
    copy: { state: CopyState; record: CopyRecord },
    label: string,
    step: Step,
    claimer?: Payee,
  ) => {
    const { before, after } = await attempt(copy.state, copy.record, label, step, true, claimer);
    for (const payee of payees) copy.record.total[payee] += after[payee] - before[payee];
    copy.record.held = after.contract;
  };

  /** Runs a step and adds what came back to the payer. */
  const returning = async (
    copy: { state: CopyState; record: CopyRecord },
    label: string,
    step: Step,
  ) => {
    const made = await attempt(copy.state, copy.record, label, step, true, "payer");
    copy.record.returned += made.after.payer - made.before.payer;
    copy.record.held = made.after.contract;
  };

  // A refund row asks for the money back where the others pay out.
  if (refunding && funded.length > 0 && wait > 0) {
    const left = (wait + SLACK_SECONDS) * 1000 - (Date.now() - deposited);
    await (chain.sleep ?? pause)(Math.max(left, 0));
  }
  for (const copy of refunding ? funded : []) {
    if (!refunding) break;
    copy.record.held = copy.record.received;
    await returning(copy, "refund", refunding);
    // With no trouble, a refund that was saved can be collected straight away.
    if (id === "REFUND" && copy.record.returned === 0n && refunding.claim) {
      await returning(copy, "refund claim", refunding.claim);
    }
  }

  // Step 6: the payout. Someone who is not in trouble and was not paid may claim straight away.
  for (const copy of refunding ? [] : funded) {
    copy.record.held = copy.record.received;
    await paying(copy, "payout", adapter.payout);
    const free: Payee[] = id === "GOOD" ? payees : payees.filter((payee) => payee === "good");
    for (const payee of free) {
      if (adapter.claim && copy.record.total[payee] === 0n) {
        await paying(copy, "claim", adapter.claim, payee);
      }
    }
    copy.record.during = { ...copy.record.total };
  }

  // Step 7: the trouble ends.
  if (funded.length > 0) await asset.endTrouble();

  // A payer with nothing back collects what was saved, and failing that asks again.
  for (const copy of refunding ? funded : []) {
    if (!refunding || copy.record.returned > 0n) continue;
    if (refunding.claim) await returning(copy, "refund claim", refunding.claim);
    if (copy.record.returned === 0n) await returning(copy, "refund again", refunding);
  }

  // Step 8: whoever is still unpaid claims, or the payout is tried again.
  for (const copy of refunding ? [] : funded) {
    const unpaid = (["bad", "good"] as const).filter(
      (payee) => payees.includes(payee) && copy.record.total[payee] === 0n,
    );
    if (unpaid.length === 0) continue;
    if (!adapter.claim) await paying(copy, "payout again", adapter.payout);
    else for (const payee of unpaid) await paying(copy, "claim", adapter.claim, payee);
  }

  // Step 9: every balance, for the total.
  const deployed = copies.map(({ state }) => state.id).filter((made) => made !== "");
  const holders = [...keys.map((key) => key.publicKey()), ...deployed];
  const found = await Promise.all(holders.map(balance));
  return {
    record: {
      id,
      decimals: asset.decimals,
      payees,
      minted,
      supply: found.reduce((sum, one) => sum + one, 0n),
      copies: copies.map(({ record }) => record),
    },
    sent,
    contracts: deployed,
  };
}
