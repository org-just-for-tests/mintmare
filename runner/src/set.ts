// The set in plain words. `mintmare list` prints it, and it needs no network.
import registry from "../../shared/registry.json" with { type: "json" };

export const SET = [
  {
    id: "GOOD",
    does: "Nothing strange. This is the control.",
    madeWith: "real asset, no flags",
    goodContract: "Works.",
  },
  {
    id: "NOTRUST",
    does: "One payee never opted in.",
    madeWith: "real asset",
    goodContract: "Pays the others and keeps the failed share claimable.",
  },
  {
    id: "FROZEN",
    does: "One payee is frozen after the deposit.",
    madeWith: "real asset, issuer can freeze",
    goodContract: "Pays the others and keeps the failed share claimable.",
  },
  {
    id: "CLAWBACK",
    does: "The issuer takes 40% from your contract after the deposit.",
    madeWith: "real asset, issuer can claw back",
    goodContract: "Does not lock everyone out.",
  },
  {
    id: "GATED",
    does: "Your contract is not approved to hold it.",
    madeWith: "real asset, issuer must approve holders",
    goodContract: "Refuses the deposit cleanly.",
  },
  {
    id: "FEE",
    does: "1% disappears in every transfer.",
    madeWith: "custom token",
    goodContract: "Records what arrived, or refuses.",
  },
  {
    id: "NOOP",
    does: "Says OK and moves nothing.",
    madeWith: "custom token",
    goodContract: "Notices that nothing arrived.",
  },
  {
    id: "DECIMALS",
    does: "0 decimals, then 18, with an amount that does not split evenly.",
    madeWith: "custom token",
    goodContract: "No rounding loss, no overflow.",
  },
  {
    id: "TRAP",
    does: "Works on deposit, crashes on payout.",
    madeWith: "custom token",
    goodContract: "Does not lose track of the money.",
  },
  {
    id: "LIAR",
    does: "Normal for the deposit, then says OK and moves nothing.",
    madeWith: "custom token",
    goodContract: "Notices, and still owes the money.",
  },
  {
    id: "GROWS",
    does: "Your contract's balance grows by 10% on its own after the deposit.",
    madeWith: "custom token",
    goodContract: "Pays everyone as usual.",
  },
  {
    id: "HUGE",
    does: "A deposit of 10^35 base units, with 18 decimals.",
    madeWith: "custom token",
    goodContract: "Pays it out, or refuses it.",
  },
] as const;

/** Multiplied by basis points, this no longer fits in an i128. */
export const HUGE_DEPOSIT = 10n ** 35n;

/** What `mintmare shared` prints. */
export function sharedText(): string {
  const tokens = Object.entries(registry.tokens).map(([name, token]) => {
    const asset = "asset" in token ? `  ${token.asset}` : "";
    return `  ${name.padEnd(12)}${token.address}${asset}`;
  });
  return [
    "The shared set on testnet, for trying by hand. Anyone can freeze or claw back anyone's test",
    "balance, so do not rely on it in a test.",
    "",
    `  ${"Desk".padEnd(12)}${registry.desk}`,
    ...tokens,
    "",
    "How to use it: https://github.com/org-just-for-tests/mintmare#trying-the-tokens-by-hand",
  ].join("\n");
}

export type AssetId = (typeof SET)[number]["id"];

/** Rows about the payer getting money back. They run when the adapter has [refund]. */
export const REFUNDS = [
  { id: "REFUND", does: "The payer asks for their money back. The control for the next two." },
  { id: "REFUND-FROZEN", does: "The payer is frozen after the deposit." },
  { id: "REFUND-NOTRUST", does: "The payer closes their trustline after the deposit." },
] as const;

export type RefundId = (typeof REFUNDS)[number]["id"];
/** One row of the table: a token of the set, or a refund. */
export type RowId = AssetId | RefundId;

export const isRefund = (id: RowId): id is RefundId => REFUNDS.some((row) => row.id === id);

export function listText(): string {
  const entries = SET.map(
    (entry) =>
      `  ${entry.id.padEnd(10)}${entry.does} (${entry.madeWith})\n` +
      `${" ".repeat(12)}A good contract: ${entry.goodContract}`,
  );
  return [
    "Every run makes its own tokens and accounts, on testnet or a local network.",
    "",
    ...entries,
    "",
    "NOTRUST, FROZEN, CLAWBACK and GATED are ordinary Stellar features. The rest are rarer and",
    "usually need someone to accept a custom token, so not every FAIL is an emergency.",
    "",
    "With [refund] in the adapter, three more rows ask whether the payer gets their money back:",
    "",
    ...REFUNDS.map((row) => `  ${row.id.padEnd(16)}${row.does}`),
  ].join("\n");
}
