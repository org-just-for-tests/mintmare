// The one place that talks to the network.
import {
  contract,
  type Keypair,
  Networks,
  Operation,
  rpc,
  TransactionBuilder,
  type xdr,
} from "@stellar/stellar-sdk";

export interface Net {
  rpcUrl: string;
  networkPassphrase: string;
  friendbotUrl: string;
}

export const TESTNET: Net = {
  rpcUrl: "https://soroban-testnet.stellar.org",
  networkPassphrase: Networks.TESTNET,
  friendbotUrl: "https://friendbot.stellar.org",
};

export const LOCAL: Net = {
  rpcUrl: "http://localhost:8000/rpc",
  networkPassphrase: Networks.STANDALONE,
  friendbotUrl: "http://localhost:8000/friendbot",
};

/** The network could not give an answer. Never a FAIL of anyone's contract. */
export class NetworkError extends Error {
  override name = "NetworkError";
}

/** The network answered: the contract call failed. */
export class ContractFailure extends Error {
  override name = "ContractFailure";
  /** The first contract error number in the message. It may be the token's, not your contract's. */
  readonly code: number | undefined;

  constructor(message: string) {
    super(message);
    this.code = contractErrorCode(message);
  }
}

export function contractErrorCode(message: string): number | undefined {
  const found = /Error\(Contract, #(\d+)\)/.exec(message);
  return found ? Number(found[1]) : undefined;
}

export function assertNotMainnet(net: Net): void {
  if (net.networkPassphrase === Networks.PUBLIC) throw new Error("Mintmare never runs on mainnet.");
}

const allowHttp = (net: Net) => net.rpcUrl.startsWith("http://localhost");

export function rpcServer(net: Net): rpc.Server {
  assertNotMainnet(net);
  return new rpc.Server(net.rpcUrl, { allowHttp: allowHttp(net) });
}

/** Runs a step that needs the network. Whatever it throws, apart from a contract failure, is ERROR. */
async function online<T>(step: () => Promise<T>): Promise<T> {
  try {
    return await step();
  } catch (error) {
    if (error instanceof ContractFailure || error instanceof NetworkError) throw error;
    if (error instanceof contract.AssembledTransaction.Errors.SimulationFailed) {
      throw new ContractFailure(error.message);
    }
    const reason = error instanceof Error ? error.message : JSON.stringify(error);
    throw new NetworkError(reason, { cause: error });
  }
}

/** Sends one transaction and waits for it. Contract transactions are simulated first. */
export async function send(
  net: Net,
  ops: xdr.Operation[],
  signers: [Keypair, ...Keypair[]],
  isContractCall = false,
): Promise<rpc.Api.GetSuccessfulTransactionResponse> {
  const server = rpcServer(net);
  return online(async () => {
    const source = await server.getAccount(signers[0].publicKey());
    const builder = new TransactionBuilder(source, {
      fee: "1000000",
      networkPassphrase: net.networkPassphrase,
    });
    for (const op of ops) builder.addOperation(op);
    let tx = builder.setTimeout(60).build();
    if (isContractCall) {
      const simulation = await server.simulateTransaction(tx);
      if (rpc.Api.isSimulationError(simulation)) throw new ContractFailure(simulation.error);
      tx = rpc.assembleTransaction(tx, simulation).build();
    }
    tx.sign(...signers);
    const sent = await server.sendTransaction(tx);
    if (sent.status !== "PENDING") {
      const code = sent.errorResult?.result.type ?? "";
      throw new NetworkError(`not accepted (${sent.status} ${code}): ${sent.hash}`);
    }
    const done = await server.pollTransaction(sent.hash);
    if (done.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
      throw new NetworkError(`transaction ${done.status}: ${sent.hash}`);
    }
    return done;
  });
}

const signing = (net: Net, signer: Keypair) => ({
  rpcUrl: net.rpcUrl,
  networkPassphrase: net.networkPassphrase,
  allowHttp: allowHttp(net),
  publicKey: signer.publicKey(),
  ...contract.basicNodeSigner(signer, net.networkPassphrase),
});

/** Uploads the WASM and deploys one fresh copy. Returns its address. */
export async function deploy(
  net: Net,
  wasm: Uint8Array,
  signer: Keypair,
  constructorArgs: Record<string, unknown> | null = null,
): Promise<string> {
  const upload = await send(net, [Operation.uploadContractWasm({ wasm })], [signer], true);
  const wasmHash = upload.returnValue;
  if (wasmHash?.type !== "scvBytes") throw new NetworkError("the upload returned no hash");
  return online(async () => {
    const tx = await contract.Client.deploy(constructorArgs, {
      ...signing(net, signer),
      wasmHash: Buffer.from(wasmHash.value.value).toString("hex"),
    });
    const sent = await tx.signAndSend();
    return (sent.result as contract.Client).options.contractId;
  });
}

export type CallResult =
  | { ok: true; value: unknown; hash?: string }
  | { ok: false; message: string; code: number | undefined };

/** A function that returns a Rust `Result` gives an `Ok` object. Save the value inside it. */
const plain = (result: unknown) => (result instanceof contract.Ok ? result.value : result);

/**
 * Calls any contract function by name. Argument types come from the contract itself.
 * A failed call is returned. A network problem is thrown as `NetworkError`.
 */
export async function call(
  net: Net,
  contractId: string,
  signer: Keypair,
  fn: string,
  args: Record<string, unknown>,
): Promise<CallResult> {
  assertNotMainnet(net);
  try {
    const client = await online(() =>
      contract.Client.from({ ...signing(net, signer), contractId }),
    );
    // Wrong names or types are the caller's mistake, so they are thrown as they are.
    client.spec.funcArgsToScVals(fn, args);
    return await online(async (): Promise<CallResult> => {
      const tx = await contract.Client.invoke(client, fn, args);
      // For an error number the contract declares, `result` returns an `Err` instead of throwing.
      const simulated: unknown = tx.result;
      if (simulated instanceof contract.Err) {
        const report = tx.simulation && "error" in tx.simulation ? tx.simulation.error : "";
        throw new ContractFailure(report || simulated.error.message);
      }
      if (tx.isReadCall) return { ok: true, value: plain(simulated) };
      const sent = await tx.signAndSend();
      const done = sent.getTransactionResponse;
      const hash = sent.sendTransactionResponse?.hash ?? "";
      // A transaction can be accepted and then fail, so the status is read before the result.
      if (done?.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
        throw new ContractFailure(`transaction ${done?.status}: ${hash}`);
      }
      return { ok: true, value: plain(sent.result), hash };
    });
  } catch (error) {
    if (!(error instanceof ContractFailure)) throw error;
    return { ok: false, message: error.message, code: error.code };
  }
}
