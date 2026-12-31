import {
  Account,
  contract,
  Keypair,
  Networks,
  Operation,
  rpc,
  SorobanDataBuilder,
} from "@stellar/stellar-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fundFromFaucet, fundings } from "../src/accounts.ts";
import {
  assertNotMainnet,
  ContractFailure,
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

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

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

describe("a busy server", () => {
  const busy = { code: -32004, message: "preflight queue full; retry later" };
  const refused = { error: "HostError: Error(Contract, #7)" } as never;

  /** `send` of a contract call, with a server that only answers what the test tells it to. */
  function sending() {
    vi.useFakeTimers();
    const key = Keypair.random();
    vi.spyOn(rpc.Server.prototype, "getAccount").mockImplementation(
      async () => new Account(key.publicKey(), "1"),
    );
    const simulate = vi.spyOn(rpc.Server.prototype, "simulateTransaction");
    const sent = vi.spyOn(rpc.Server.prototype, "sendTransaction");
    const start = () => send(TESTNET, [Operation.bumpSequence({ bumpTo: "1" })], [key], true);
    return { simulate, sent, start };
  }

  it("is asked again, and its real answer is the one that counts", async () => {
    const { simulate, sent, start } = sending();
    simulate.mockRejectedValueOnce(busy).mockRejectedValueOnce(busy).mockResolvedValue(refused);
    const outcome = expect(start()).rejects.toMatchObject({ name: "ContractFailure", code: 7 });
    await vi.runAllTimersAsync();
    await outcome;
    expect(simulate).toHaveBeenCalledTimes(3);
    expect(sent).not.toHaveBeenCalled();
  });

  it("is ERROR if it is still busy after five more tries", async () => {
    const { simulate, start } = sending();
    simulate.mockRejectedValue(busy);
    const outcome = expect(start()).rejects.toBeInstanceOf(NetworkError);
    await vi.runAllTimersAsync();
    await outcome;
    expect(simulate).toHaveBeenCalledTimes(6);
  });

  it("is the only thing that is asked again", async () => {
    const { simulate, start } = sending();
    simulate.mockRejectedValue({ code: -32603, message: "something else" });
    const outcome = expect(start()).rejects.not.toBeInstanceOf(ContractFailure);
    await vi.runAllTimersAsync();
    await outcome;
    expect(simulate).toHaveBeenCalledTimes(1);
  });
});

describe("contract error numbers", () => {
  it("reads the first one in a report", () => {
    expect(contractErrorCode("HostError: Error(Contract, #11) then Error(Contract, #1)")).toBe(11);
    expect(contractErrorCode("HostError: Error(WasmVm, InvalidAction)")).toBeUndefined();
  });
});

describe("a budget that was too small", () => {
  const failed = (code: string) => ({
    status: rpc.Api.GetTransactionStatus.FAILED,
    resultXdr: {
      result: {
        type: "txFailed",
        value: [{ type: "opInner", value: { type: "invokeHostFunction", value: { type: code } } }],
      },
    },
  });
  const short = () => failed("invokeHostFunctionResourceLimitExceeded");
  const worked = { status: rpc.Api.GetTransactionStatus.SUCCESS };

  /** A contract whose transactions end as told. Returns the bytes each one could write. */
  function answering(answers: unknown[]) {
    const budgets: number[] = [];
    const client = { spec: { funcArgsToScVals: () => [] } };
    vi.spyOn(contract.Client, "from").mockResolvedValue(client as never);
    vi.spyOn(contract.Client, "invoke").mockImplementation((async () => ({
      result: null,
      isReadCall: false,
      simulationTransactionData: new SorobanDataBuilder()
        .setResources(100, 200, 292)
        .setResourceFee(1000n)
        .build(),
      get simulationData() {
        return { transactionData: this.simulationTransactionData };
      },
      needsNonInvokerSigningBy: () => [],
      async signAndSend() {
        budgets.push(this.simulationData.transactionData.resources.writeBytes);
        const done = answers.shift();
        return {
          getTransactionResponse: done,
          sendTransactionResponse: { hash: "abc" },
          result: 7n,
        };
      },
    })) as never);
    return budgets;
  }
  // A new signer each time, because clients are kept by signer.
  const refund = () => call(LOCAL, someContract, Keypair.random(), "refund", {});

  it("sends the call once more with room, and takes that answer", async () => {
    const budgets = answering([short(), worked]);
    await expect(refund()).resolves.toMatchObject({ ok: true, value: 7n });
    expect(budgets).toEqual([292, 4292]);
  });

  it("never calls it a refusal, even when room does not help", async () => {
    answering([short(), short()]);
    const result = refund();
    await expect(result).rejects.toThrow("even with room added");
    await expect(result).rejects.not.toBeInstanceOf(ContractFailure);
    await expect(result).rejects.not.toBeInstanceOf(NetworkError);
  });

  it("sends any other failure only once, as the contract's answer", async () => {
    const budgets = answering([failed("invokeHostFunctionTrapped")]);
    await expect(refund()).resolves.toMatchObject({ ok: false });
    expect(budgets).toEqual([292]);
  });
});

describe("one faucet funding", () => {
  const names = (count: number) => Array.from({ length: count }, (_, i) => `n${i}`);

  it("pays for as many accounts as it can", () => {
    expect(fundings(names(198), () => "50").map((group) => group.length)).toEqual([198]);
    expect(fundings(names(199), () => "50").map((group) => group.length)).toEqual([198, 1]);
  });

  it("never gives away more than it has", () => {
    const balance = (name: string) => (name < "n2" ? "500" : "50");
    for (const group of fundings(names(400), balance)) {
      const total = group.reduce((sum, name) => sum + Number(balance(name)), 0);
      expect(total).toBeLessThanOrEqual(9900);
    }
    expect(fundings(names(400), balance).flat()).toHaveLength(400);
  });
});
