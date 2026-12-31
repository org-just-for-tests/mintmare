// A stand-in for the network: the nine tokens and the two example escrows, in memory.
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import type { Chain } from "../src/lane.ts";
import type { CallResult } from "../src/net.ts";
import type { RowId } from "../src/set.ts";

export type Kind = "careful" | "careless";

/** Ways to misbehave that the real examples do not, to test the checks and the errors. */
export interface Faults {
  /** Throws for a call, as the network would. */
  network?: (id: RowId, fn: string) => Error | undefined;
  /** A failed payout that still moves this much to `good`, which no real network allows. */
  leak?: bigint;
  /** A refund the contract refuses even with a good token. */
  noRefund?: boolean;
  /** A refund that simply fails when the payer cannot be paid, and saves nothing. */
  plainRefund?: boolean;
}

class Refused extends Error {
  readonly code: number;
  readonly by: string;
  constructor(code: number, by: string) {
    super(`Error(Contract, #${code})`);
    this.code = code;
    this.by = by;
  }
}

interface Token {
  id: RowId;
  address: string;
  balances: Map<string, bigint>;
  trusted: Set<string>;
  frozen: Set<string>;
  trapped: boolean;
}

interface Escrow {
  payer?: string;
  token?: string;
  held: bigint;
  owed: Map<string, bigint>;
}

const CLASSIC: RowId[] = [
  "GOOD",
  "NOTRUST",
  "FROZEN",
  "CLAWBACK",
  "GATED",
  "REFUND",
  "REFUND-FROZEN",
  "REFUND-NOTRUST",
];
const newAddress = () => StrKey.encodeContract(Keypair.random().rawPublicKey());

export function fakeChain(kind: Kind, faults: Faults = {}): Chain {
  const tokens = new Map<string, Token>();
  const escrows = new Map<string, Escrow>();

  const balanceOf = (token: Token, who: string) => token.balances.get(who) ?? 0n;
  const add = (token: Token, who: string, by: bigint) =>
    token.balances.set(who, balanceOf(token, who) + by);
  const needsTrust = (token: Token, who: string) =>
    CLASSIC.includes(token.id) && who.startsWith("G") && !token.trusted.has(who);

  function transfer(token: Token, from: string, to: string, amount: bigint) {
    const refuse = (code: number) => {
      throw new Refused(code, token.address);
    };
    if (token.trapped) refuse(4);
    if (needsTrust(token, from) || needsTrust(token, to)) refuse(13);
    if (token.frozen.has(from) || token.frozen.has(to)) refuse(11);
    if (token.id === "GATED" && (from.startsWith("C") || to.startsWith("C"))) refuse(11);
    if (token.id === "NOOP") return;
    if (balanceOf(token, from) < amount) refuse(10);
    add(token, from, -amount);
    add(token, to, token.id === "FEE" ? amount - amount / 100n : amount);
  }

  /** Whether a payment worked, as `try_transfer` reports it. */
  function tried(token: Token, from: string, to: string, amount: bigint): boolean {
    try {
      transfer(token, from, to, amount);
      return true;
    } catch (error) {
      if (error instanceof Refused) return false;
      throw error;
    }
  }

  function run(id: string, fn: string, args: Record<string, unknown>): unknown {
    const escrow = escrows.get(id) as Escrow;
    const own = (code: number) => new Refused(code, id);
    if (fn === "held") return escrow.held;
    const token = tokens.get((args.token as string) ?? escrow.token ?? "") as Token;
    if (fn === "deposit") {
      if (escrow.token) throw own(5);
      const amount = args.amount as bigint;
      const before = balanceOf(token, id);
      transfer(token, args.from as string, id, amount);
      const received = balanceOf(token, id) - before;
      if (kind === "careful" && received <= 0n) throw own(1);
      escrow.payer = args.from as string;
      escrow.token = token.address;
      escrow.held = kind === "careful" ? received : amount;
      return escrow.held;
    }
    if (fn === "claim") {
      const payee = args.payee as string;
      const owed = escrow.owed.get(payee);
      if (owed === undefined) throw own(2);
      if (!tried(token, id, payee, owed)) throw own(4);
      escrow.owed.delete(payee);
      return owed;
    }
    if (!escrow.token) throw own(3);
    const real = balanceOf(token, id);
    const available = kind === "careful" && real < escrow.held ? real : escrow.held;
    if (fn === "refund") {
      if (faults.noRefund) throw own(7);
      const payer = escrow.payer as string;
      escrow.held = 0n;
      if (faults.plainRefund) transfer(token, id, payer, available);
      else if (!tried(token, id, payer, available) && kind === "careful") {
        escrow.owed.set(payer, (escrow.owed.get(payer) ?? 0n) + available);
        return 1;
      }
      return 0;
    }
    const payees = args.payees as string[];
    let left = available;
    let saved = 0;
    escrow.held = 0n;
    for (const [i, payee] of payees.entries()) {
      const share = i === payees.length - 1 ? left : available / BigInt(payees.length);
      left -= share;
      if (kind === "careless") transfer(token, id, payee, share);
      else if (!tried(token, id, payee, share)) {
        escrow.owed.set(payee, (escrow.owed.get(payee) ?? 0n) + share);
        saved += 1;
      }
    }
    return saved;
  }

  return {
    async asset(id, roles, places) {
      const token: Token = {
        id,
        address: newAddress(),
        balances: new Map(),
        trusted: new Set(),
        frozen: new Set(),
        trapped: false,
      };
      tokens.set(token.address, token);
      const bad = roles.bad.publicKey();
      const payer = roles.payer.publicKey();
      const holders = [roles.payer, roles.good, roles.bad, ...(roles.others ?? [])];
      for (const holder of holders) token.trusted.add(holder.publicKey());
      if (id === "NOTRUST") token.trusted.delete(bad);
      return {
        token: token.address,
        decimals: id === "DECIMALS" ? places : 7,
        mint: async (to, amount) => void add(token, to, amount),
        balance: async (who) => balanceOf(token, who),
        startTrouble: async (contracts) => {
          if (id === "FROZEN") token.frozen.add(bad);
          if (id === "TRAP") token.trapped = true;
          if (id === "REFUND-FROZEN") token.frozen.add(payer);
          if (id === "REFUND-NOTRUST") {
            token.balances.set(payer, 0n);
            token.trusted.delete(payer);
          }
          if (id !== "CLAWBACK") return;
          for (const one of contracts) add(token, one, -(balanceOf(token, one) * 40n) / 100n);
        },
        endTrouble: async () => {
          token.frozen.delete(bad);
          token.frozen.delete(payer);
          token.trusted.add(bad);
          token.trusted.add(payer);
          token.trapped = false;
        },
      };
    },

    async deploy() {
      const id = newAddress();
      escrows.set(id, { held: 0n, owed: new Map() });
      return id;
    },

    async call(contractId, _signer, fn, args): Promise<CallResult> {
      const asked = tokens.get(contractId) ?? tokens.get((args.token as string) ?? "");
      const about = asked ?? tokens.get(escrows.get(contractId)?.token ?? "");
      const lost = about && faults.network?.(about.id, fn);
      if (lost) throw lost;

      const token = tokens.get(contractId);
      if (token) {
        const who = args.id as string;
        if (needsTrust(token, who)) return refused(new Refused(13, token.address));
        return { ok: true, value: balanceOf(token, who) };
      }
      // A failed call changes nothing: put everything back as it was.
      const kept = [...tokens.values()].map((one) => [one, new Map(one.balances)] as const);
      const escrow = escrows.get(contractId) as Escrow;
      const before = { ...escrow, owed: new Map(escrow.owed) };
      try {
        return { ok: true, value: run(contractId, fn, args) };
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
        for (const [one, balances] of kept) one.balances = balances;
        escrows.set(contractId, before);
        if (faults.leak && fn === "payout" && about) {
          add(about, (args.payees as string[])[0] as string, faults.leak);
        }
        return refused(error);
      }
    },
  };
}

const refused = (error: Refused): CallResult => ({
  ok: false,
  message: error.message,
  code: error.code,
  raisedBy: error.by,
});
