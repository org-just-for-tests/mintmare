import { Keypair, Networks, Operation } from "@stellar/stellar-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fundFromFaucet } from "../src/accounts.ts";
import {
  assertNotMainnet,
  call,
  contractErrorCode,
  LOCAL,
  type Net,
  NetworkError,
  send,
  TESTNET,
} from "../src/net.ts";

const mainnet: Net = { ...TESTNET, networkPassphrase: Networks.PUBLIC };
const unreachable: Net = { ...LOCAL, rpcUrl: "http://localhost:1/rpc" };
const someContract = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";

afterEach(() => vi.unstubAllGlobals());

describe("the mainnet block", () => {
  it("accepts testnet and local", () => {
    expect(() => assertNotMainnet(TESTNET)).not.toThrow();
    expect(() => assertNotMainnet(LOCAL)).not.toThrow();
  });

  it("stops every way of reaching the network before anything is sent", async () => {
    const fetched = vi.fn();
    vi.stubGlobal("fetch", fetched);
    const key = Keypair.random();
    expect(() => assertNotMainnet(mainnet)).toThrow("never runs on mainnet");
    await expect(send(mainnet, [Operation.bumpSequence({ bumpTo: "1" })], [key])).rejects.toThrow(
      "mainnet",
    );
    await expect(call(mainnet, someContract, key, "balance", {})).rejects.toThrow("mainnet");
    await expect(fundFromFaucet(mainnet, key.publicKey())).rejects.toThrow("mainnet");
    expect(fetched).not.toHaveBeenCalled();
  });
});

describe("a network failure", () => {
  it("comes out of a call as ERROR, not as a failed call", async () => {
    const outcome = call(unreachable, someContract, Keypair.random(), "balance", {});
    await expect(outcome).rejects.toBeInstanceOf(NetworkError);
  });

  it("comes out of send as ERROR too", async () => {
    const op = Operation.bumpSequence({ bumpTo: "1" });
    await expect(send(unreachable, [op], [Keypair.random()])).rejects.toBeInstanceOf(NetworkError);
  });
});

describe("contract error numbers", () => {
  it("reads the first one in a report", () => {
    expect(contractErrorCode("HostError: Error(Contract, #11) then Error(Contract, #1)")).toBe(11);
    expect(contractErrorCode("HostError: Error(WasmVm, InvalidAction)")).toBeUndefined();
  });
});
