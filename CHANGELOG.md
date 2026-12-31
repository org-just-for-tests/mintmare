# Changelog

## 0.4.0

- Three more rows (Milestone 11). `LIAR`: after the deposit the token says OK and moves nothing for a while.
  `GROWS`: your contract's balance grows by 10% on its own. `HUGE`: a deposit of 10^35 base units.
- The example escrows changed to match. The careful one now checks its own balance after every transfer. The
  careless one splits in basis points, which overflows on `HUGE`.
- A run with many rows asks the testnet faucet twice.
- A `REFUND` row the network lost no longer says the refund does not work with a normal token.
- `mintmare-testkit` 0.4.0: `liar`, `grows` and `grow(contract)`.

## 0.3.0

- With `[refund]` in the adapter, three more rows ask whether the payer gets their money back when frozen or
  without a trustline (Milestone 10). `{deadline}` and `wait` are for contracts that open refunds late.
- A call that runs out of the resources its simulation measured is sent again with room, instead of being read
  as the contract refusing it.
- `mintmare-testkit` 0.2.0: `notrust`, `clawback`, `gated`, `decimals` and `trap`, so all nine tokens work in Rust
  unit tests (Milestone 9).

## 0.1.0

- Project skeleton (Milestone 0).
- Network calls, accounts, the frozen asset and the mainnet block (Milestone 1).
- OddCoin, Desk and the two example escrows as WASM, with their hashes (Milestone 2).
- The nine test tokens, each checked on testnet, and `mintmare list` (Milestone 3).
- The adapter file, its checks and `mintmare init` (Milestone 4).
- `mintmare run`: the lanes, the checks K1 to K6, the table and the JSON report (Milestone 5).
- `mintmare-testkit`: `good`, `frozen`, `fee` and `noop` for Rust unit tests (Milestone 5b).
- The adapter for the bounty escrow, and two fixes it showed were needed: enough test XLM for contracts that
  pay their code's rent, and a clear message when an account runs out (Milestone 6).
- The adapter for Sororail's escrow, and plainer wording for a contract that pays one person.
- A contract that pays one person now fails K2 when a clawback leaves it unable to pay anything.
- A shared public set of the tokens on testnet, printed by `mintmare shared` and kept alive by a weekly job.
- Desk can switch `TRAP` on and off.
- The npm package, two downloadable examples, and both examples on a local network in CI (Milestone 8).
- A server that is too busy to simulate is asked again, so a run no longer marks a token ERROR for that.
