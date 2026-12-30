// Milestone 1 gate: make a FROZEN asset on testnet and show that a transfer then fails with error 11.
import { Operation } from "@stellar/stellar-sdk";
import { makeAccounts } from "../src/accounts.ts";
import { FLAGS, makeClassic } from "../src/assets.ts";
import { type CallResult, call, send, TESTNET } from "../src/net.ts";

const net = TESTNET;
const started = Date.now();
const unit = 10_000_000n; // the built-in asset contract uses 7 decimals

function check(what: string, passed: boolean, detail = "") {
  console.log(`  ${passed ? "ok  " : "FAIL"} ${what}${detail ? `  ${detail}` : ""}`);
  if (!passed) throw new Error(`not as expected: ${what}`);
}

const shown = (result: CallResult) =>
  result.ok ? (result.hash ?? "") : `error ${result.code ?? result.message}`;

console.log("Creating accounts on testnet...");
const { issuer, user, friend } = await makeAccounts(net, ["issuer", "user", "friend"]);
const { asset, contractId } = await makeClassic(net, issuer, "FROZEN", FLAGS.FROZEN);
console.log(`Asset contract ${contractId}`);

for (const holder of [user, friend]) await send(net, [Operation.changeTrust({ asset })], [holder]);
await send(
  net,
  [Operation.payment({ destination: user.publicKey(), asset, amount: "100" })],
  [issuer],
);

const balance = async (who: string) => {
  const read = await call(net, contractId, issuer, "balance", { id: who });
  if (!read.ok) throw new Error(read.message);
  return read.value as bigint;
};
const transfer = () =>
  call(net, contractId, user, "transfer", {
    from: user.publicKey(),
    to: friend.publicKey(),
    amount: 10n * unit,
  });
const freeze = (frozen: boolean) =>
  call(net, contractId, issuer, "set_authorized", { id: user.publicKey(), authorize: !frozen });

const before = await transfer();
check("a transfer works before the freeze", before.ok, shown(before));

const froze = await freeze(true);
check("the issuer freezes the user", froze.ok, shown(froze));

const blocked = await transfer();
check("a transfer now fails with error 11", !blocked.ok && blocked.code === 11, shown(blocked));
check("no money moved", (await balance(user.publicKey())) === 90n * unit, "user still holds 90");

const thawed = await freeze(false);
check("the issuer unfreezes the user", thawed.ok, shown(thawed));

const after = await transfer();
check("a transfer works again", after.ok, shown(after));
check("the friend holds 20", (await balance(friend.publicKey())) === 20n * unit);

console.log(`Done in ${Math.round((Date.now() - started) / 1000)} seconds.`);
