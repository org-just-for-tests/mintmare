// The one place that talks to the network.
import {
  contract,
  type Keypair,
  Networks,
  Operation,
  rpc,
  StrKey,
  scValToNative,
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
  /** The contract that raised that error, which is the token as often as the one called. */
  readonly raisedBy: string | undefined;

  constructor(message: string, events?: readonly xdr.DiagnosticEvent[]) {
    super(message);
    this.code = contractErrorCode(message);
    this.raisedBy = whoRaised(events, this.code);
  }
}

/** The oldest diagnostic event with this error number is from whoever raised it first. */
function whoRaised(
  events: readonly xdr.DiagnosticEvent[] | undefined,
  code: number | undefined,
): string | undefined {
  for (const { event } of events ?? []) {
    const [kind, error] = event.body.value.topics.map((topic) => scValToNative(topic));
    if (kind !== "error" || error?.code !== code || !event.contractId) continue;
    return StrKey.encodeContract(Buffer.from(event.contractId.value));
  }
  return undefined;
}

export function contractErrorCode(message: string): number | undefined {
  const found = /Error\(Contract, #(\d+)\)/.exec(message);
  return found ? Number(found[1]) : undefined;
}

export function assertNotMainnet(net: Net): void {
  if (net.networkPassphrase === Networks.PUBLIC) throw new Error("Mintmare never runs on mainnet.");
}

const allowHttp = (net: Net) => /^http:\/\/(localhost|127\.0\.0\.1)[:/]/.test(net.rpcUrl);

export function rpcServer(net: Net): rpc.Server {
  assertNotMainnet(net);
  return new rpc.Server(net.rpcUrl, { allowHttp: allowHttp(net) });
}

/** Runs a step that needs the network. Whatever it throws, apart from a contract failure, is ERROR. */
/** What to throw when a step did not work and the contract was not the one refusing. */
export function unanswered(reason: string, cause?: unknown): Error {
  // The network did answer: the account cannot pay. Trying again would not help.
  if (/tx_?insufficient_?balance/i.test(reason)) {
    const why = "an account ran out of test XLM while paying for a call (tx_insufficient_balance)";
    return new Error(why, { cause });
  }
  return new NetworkError(reason, { cause });
}

async function online<T>(step: () => Promise<T>): Promise<T> {
  try {
    return await step();
  } catch (error) {
    if (error instanceof ContractFailure || error instanceof NetworkError) throw error;
    if (error instanceof contract.AssembledTransaction.Errors.SimulationFailed) {
      throw new ContractFailure(error.message);
    }
    const reason = error instanceof Error ? error.message : JSON.stringify(error);
    throw unanswered(reason, error);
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
      if (rpc.Api.isSimulationError(simulation)) {
        throw new ContractFailure(simulation.error, simulation.events);
      }
      tx = rpc.assembleTransaction(tx, simulation).build();
    }
    tx.sign(...signers);
    const sent = await server.sendTransaction(tx);
    if (sent.status !== "PENDING") {
      const code = sent.errorResult?.result.type ?? "";
      throw unanswered(`not accepted (${sent.status} ${code}): ${sent.hash}`);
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

/** Uploads a WASM file once, for any number of copies. Returns its hash. */
export async function upload(net: Net, wasm: Uint8Array, signer: Keypair): Promise<string> {
  const upload = await send(net, [Operation.uploadContractWasm({ wasm })], [signer], true);
  const wasmHash = upload.returnValue;
  if (wasmHash?.type !== "scvBytes") throw new NetworkError("the upload returned no hash");
  return Buffer.from(wasmHash.value.value).toString("hex");
}

/** Deploys one fresh copy of uploaded WASM. Returns its address. */
export async function deployCopy(
  net: Net,
  wasmHash: string,
  signer: Keypair,
  constructorArgs: Record<string, unknown> | null = null,
): Promise<string> {
  return online(async () => {
    const tx = await contract.Client.deploy(constructorArgs, {
      ...signing(net, signer),
      wasmHash,
    });
    const sent = await tx.signAndSend();
    return (sent.result as contract.Client).options.contractId;
  });
}

/** Uploads the WASM and deploys one fresh copy. Returns its address. */
export async function deploy(
  net: Net,
  wasm: Uint8Array,
  signer: Keypair,
  constructorArgs: Record<string, unknown> | null = null,
): Promise<string> {
  return deployCopy(net, await upload(net, wasm, signer), signer, constructorArgs);
}

export type CallResult =
  | { ok: true; value: unknown; hash?: string }
  | { ok: false; message: string; code: number | undefined; raisedBy: string | undefined };

/** A function that returns a Rust `Result` gives an `Ok` object. Save the value inside it. */
const plain = (result: unknown) => (result instanceof contract.Ok ? result.value : result);

// Reading a contract's description takes two requests, so each client is kept.
const clients = new Map<string, Promise<contract.Client>>();

function clientFor(net: Net, contractId: string, signer: Keypair) {
  const key = [net.rpcUrl, contractId, signer.publicKey()].join(" ");
  let client = clients.get(key);
  if (!client) {
    client = contract.Client.from({ ...signing(net, signer), contractId });
    clients.set(key, client);
    client.catch(() => clients.delete(key));
  }
  return client;
}

/** A simulation that failed is the contract's answer, with who raised the error in its events. */
function refusedInSimulation(tx: contract.AssembledTransaction<unknown>): void {
  const simulation = tx.simulation;
  if (simulation && rpc.Api.isSimulationError(simulation)) {
    throw new ContractFailure(simulation.error, simulation.events);
  }
}

/**
 * Calls any contract function by name. Argument types come from the contract itself.
 * A failed call is returned. A network problem is thrown as `NetworkError`. `others` sign for
 * anyone besides `signer` whose permission the call needs.
 */
export async function call(
  net: Net,
  contractId: string,
  signer: Keypair,
  fn: string,
  args: Record<string, unknown>,
  others: readonly Keypair[] = [],
): Promise<CallResult> {
  assertNotMainnet(net);
  try {
    const client = await online(() => clientFor(net, contractId, signer));
    // Wrong names or types are the caller's mistake, so they are thrown as they are.
    client.spec.funcArgsToScVals(fn, args);
    return await online(async (): Promise<CallResult> => {
      const tx = await contract.Client.invoke(client, fn, args);
      refusedInSimulation(tx);
      // For an error number the contract declares, `result` returns an `Err` instead of throwing.
      const simulated: unknown = tx.result;
      if (simulated instanceof contract.Err) throw new ContractFailure(simulated.error.message);
      if (tx.isReadCall) return { ok: true, value: plain(simulated) };
      const needed = tx.needsNonInvokerSigningBy();
      for (const address of needed) {
        const other = others.find((one) => one.publicKey() === address);
        if (!other) throw new Error(`${fn} needs a signature from ${address}, which is not ours.`);
        await tx.signAuthEntries({
          address,
          ...contract.basicNodeSigner(other, net.networkPassphrase),
        });
      }
      if (needed.length > 0) {
        await tx.simulate();
        refusedInSimulation(tx);
      }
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
    return { ok: false, message: error.message, code: error.code, raisedBy: error.raisedBy };
  }
}
