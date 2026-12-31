// The faucet and the accounts a run needs. Keys live in memory only.
import { Keypair, Operation } from "@stellar/stellar-sdk";
import { assertNotMainnet, type Net, NetworkError, send } from "./net.ts";

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** Asks the faucet for test XLM, waiting longer after each refusal. */
export async function fundFromFaucet(net: Net, publicKey: string, attempts = 5): Promise<void> {
  assertNotMainnet(net);
  let reason = "";
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt > 0) await sleep(2000 * 2 ** (attempt - 1));
    try {
      const reply = await fetch(`${net.friendbotUrl}?addr=${encodeURIComponent(publicKey)}`);
      if (reply.ok) return;
      reason = `HTTP ${reply.status}`;
    } catch (error) {
      reason = error instanceof Error ? error.message : String(error);
    }
  }
  throw new NetworkError(`the faucet did not fund the account: ${reason}`);
}

/** What one faucet funding can give away, keeping some back for the reserve and the fees. */
const PER_FUNDING = 9900;

/** Splits the names into groups that one funding each can pay for. */
export function fundings<Name extends string>(
  names: readonly Name[],
  startingBalance: (name: Name) => string,
): Name[][] {
  const groups: Name[][] = [];
  let left = 0;
  for (const name of names) {
    const cost = Number(startingBalance(name));
    if (cost > left) {
      groups.push([]);
      left = PER_FUNDING;
    }
    groups.at(-1)?.push(name);
    left -= cost;
  }
  return groups;
}

/**
 * Makes a funded account and creates the others from it, so a run asks the faucet as seldom as it
 * can: once, or twice when there are many.
 */
export async function makeAccounts<Name extends string>(
  net: Net,
  names: readonly Name[],
  startingBalance: (name: Name) => string = () => "50",
): Promise<Record<Name, Keypair>> {
  const accounts = {} as Record<Name, Keypair>;
  for (const group of fundings(names, startingBalance)) {
    const funder = Keypair.random();
    await fundFromFaucet(net, funder.publicKey());
    const ops = group.map((name) => {
      accounts[name] = Keypair.random();
      return Operation.createAccount({
        destination: accounts[name].publicKey(),
        startingBalance: startingBalance(name),
      });
    });
    // One transaction holds at most 100 operations.
    for (let from = 0; from < ops.length; from += 100) {
      await send(net, ops.slice(from, from + 100), [funder]);
    }
  }
  return accounts;
}
