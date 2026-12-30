// The ways a `call` can end, against the probe contract on a real network: pnpm test:net
import { readFileSync } from "node:fs";
import { type Asset, type Keypair, Operation } from "@stellar/stellar-sdk";
import { beforeAll, describe, expect, it } from "vitest";
import { makeAccounts } from "../../src/accounts.ts";
import { FLAGS, makeClassic } from "../../src/assets.ts";
import { call, deploy, LOCAL, type Net, NetworkError, send, TESTNET } from "../../src/net.ts";

const net: Net = process.env.MINTMARE_NETWORK === "local" ? LOCAL : TESTNET;
const amount = 10_000_000n;

let user: Keypair;
let issuer: Keypair;
let friend: Keypair;
let probe: string;
let token: string;

beforeAll(async () => {
  ({ issuer, user, friend } = await makeAccounts(net, ["issuer", "user", "friend"]));
  const made = await makeClassic(net, issuer, "PROBE", FLAGS.FROZEN);
  token = made.contractId;
  const asset: Asset = made.asset;
  for (const holder of [user, friend]) {
    await send(net, [Operation.changeTrust({ asset })], [holder]);
  }
  await send(
    net,
    [Operation.payment({ destination: user.publicKey(), asset, amount: "100" })],
    [issuer],
  );
  probe = await deploy(net, readFileSync(new URL("../fixtures/probe.wasm", import.meta.url)), user);
}, 240_000);

const passOn = (units: bigint) =>
  call(net, probe, user, "pass_on", {
    token,
    from: user.publicKey(),
    to: friend.publicKey(),
    amount: units,
  });

const freeze = (frozen: boolean) =>
  call(net, token, issuer, "set_authorized", { id: user.publicKey(), authorize: !frozen });

describe("call", () => {
  it("returns a success from a `Result` function as a plain value, without sending a read", async () => {
    await expect(call(net, probe, user, "check", { amount: 5n, refuse: false })).resolves.toEqual({
      ok: true,
      value: 5n,
    });
  });

  it("returns a plain value after sending a transaction too", async () => {
    const sent = await passOn(amount);
    expect(sent).toMatchObject({ ok: true, value: amount });
    expect(sent.ok && sent.hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("returns an error the contract declares as a failed call", async () => {
    const refused = await call(net, probe, user, "check", { amount: 5n, refuse: true });
    expect(refused).toMatchObject({ ok: false, code: 1 });
  });

  it("returns an error raised by the token as a failed call, under either kind of number", async () => {
    // 10 is the token's "balance too low". The probe does not declare it, so the SDK throws.
    await expect(passOn(1000n * amount)).resolves.toMatchObject({ ok: false, code: 10 });
    // 11 is the token's "not authorised". The probe declares an 11 too, so the SDK returns an `Err`.
    await expect(freeze(true)).resolves.toMatchObject({ ok: true });
    await expect(passOn(amount)).resolves.toMatchObject({ ok: false, code: 11 });
    await expect(freeze(false)).resolves.toMatchObject({ ok: true });
  });

  it("signs for a second person, and says who raised an error", async () => {
    const args = { token, from: friend.publicKey(), to: user.publicKey(), amount: 1n };
    // `user` sends the transaction, and `friend` has to agree to their own money moving.
    await expect(call(net, probe, user, "pass_on", args)).rejects.toThrow("needs a signature");
    const signed = await call(net, probe, user, "pass_on", args, [friend]);
    expect(signed).toMatchObject({ ok: true, value: 1n });
    const tooMuch = { ...args, amount: 1000n * amount };
    const byToken = await call(net, probe, user, "pass_on", tooMuch, [friend]);
    expect(byToken).toMatchObject({ ok: false, code: 10, raisedBy: token });
    const byProbe = await call(net, probe, user, "check", { amount: 1n, refuse: true });
    expect(byProbe).toMatchObject({ ok: false, code: 1, raisedBy: probe });
  });

  it("throws a network failure as ERROR", async () => {
    const gone = { ...net, rpcUrl: "http://localhost:1/rpc" };
    await expect(call(gone, probe, user, "check", { amount: 5n, refuse: false })).rejects.toThrow(
      NetworkError,
    );
  });
});
