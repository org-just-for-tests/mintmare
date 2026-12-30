// The converted arguments, accepted by a real contract on a real network: pnpm test:net
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { makeAccounts } from "../../src/accounts.ts";
import { specOf } from "../../src/adapter.ts";
import { coerce } from "../../src/coerce.ts";
import { call, deploy, LOCAL, type Net, TESTNET } from "../../src/net.ts";

const net: Net = process.env.MINTMARE_NETWORK === "local" ? LOCAL : TESTNET;
const wasm = readFileSync(new URL("../fixtures/shapes.wasm", import.meta.url));

let accounts: Awaited<ReturnType<typeof makeAccounts<"user">>>;
beforeAll(async () => {
  accounts = await makeAccounts(net, ["user"]);
}, 180_000);

describe("coerce on the network", () => {
  it("sends a constructor and every type, and gets the same values back", async () => {
    const user = accounts.user;
    const who = user.publicKey();
    const id = await deploy(net, wasm, user, { owner: who, note: null });
    const spec = specOf(wasm);
    const type = spec.getFunc("echo").inputs[0]?.type;
    if (!type) throw new Error("echo has changed");
    const all = coerce(
      spec,
      type,
      {
        who,
        big: "-170141183460469231731687303715884105728",
        huge: "340282366920938463463374607431768211455",
        time: "9007199254740993",
        offset: -5n,
        count: 7n,
        change: -3n,
        yes: true,
        text: "hello",
        word: "a_word",
        hash: "ab".repeat(32),
        data: "0x0102",
        shares: [{ winner: who, share_bps: 5000n }],
        maybe: who,
        colour: { tag: "Mix", values: [1n, 2n] },
        level: "High",
      },
      "all",
      () => undefined,
    );
    const echoed = await call(net, id, user, "echo", { all });
    expect(echoed).toMatchObject({
      ok: true,
      value: {
        who,
        big: -(2n ** 127n),
        time: 9007199254740993n,
        count: 7,
        shares: [{ winner: who, share_bps: 5000 }],
        maybe: who,
        colour: { tag: "Mix", values: [1, 2] },
        level: 2,
      },
    });
    const summary = await call(net, id, user, "summary", {});
    expect(summary).toMatchObject({ ok: true, value: { owner: who, held: 7n } });
  }, 120_000);
});
