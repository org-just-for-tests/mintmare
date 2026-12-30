// Makes each bad asset. Milestone 3 adds the rest of the set.
import {
  Asset,
  type AuthFlag,
  AuthRevocableFlag,
  type Keypair,
  Operation,
} from "@stellar/stellar-sdk";
import { type Net, send } from "./net.ts";

export const FLAGS = {
  FROZEN: AuthRevocableFlag as AuthFlag,
};

/** Flags first, then the asset contract. The order matters for clawback. */
export async function makeClassic(net: Net, issuer: Keypair, code: string, flags?: AuthFlag) {
  const asset = new Asset(code, issuer.publicKey());
  if (flags) await send(net, [Operation.setOptions({ setFlags: flags })], [issuer]);
  await send(net, [Operation.createStellarAssetContract({ asset })], [issuer], true);
  return { asset, contractId: asset.contractId(net.networkPassphrase) };
}
