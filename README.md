# Mintmare

Deliberately misbehaving Stellar tokens, plus one command that throws them at your smart contract and
shows which ones break it. Testnet and local network only, never mainnet.

*Your contract works with a good token. Try these.*

**Status: Milestone 11.** `mintmare` 0.4.0 is [on npm](https://www.npmjs.com/package/mintmare). A shared set of the tokens is on testnet, for
trying by hand. `mintmare-testkit` 0.4.0 has the same behaviours for Rust unit tests. `mintmare run` works on testnet, and on the two example escrows it gives the
expected results. It has been run against two real escrows by other teams, with results not yet published.
The plan is in [BUILD.md](BUILD.md).

## Try it

With Node 22.12 or newer, in an empty folder (in Windows PowerShell, type `curl.exe`):

```sh
curl -LO https://raw.githubusercontent.com/org-just-for-tests/mintmare/0.4.0/runner/test/fixtures/example-careless.wasm
curl -LO https://raw.githubusercontent.com/org-just-for-tests/mintmare/0.4.0/adapters/example-careless.toml
npx mintmare@0.4.0 run --config example-careless.toml --only FROZEN
```

This runs an escrow that is broken on purpose against a token that freezes a payee. It takes about two minutes,
and the first time `npx` also downloads about 100 MB.

```text
  GOOD      PASS
  FROZEN    FAIL  good got 0 of 500 in the payout with `bad` in trouble  K2
```

## In CI

[mintmare-ci-example](https://github.com/org-just-for-tests/mintmare-ci-example) runs every token against a
contract in GitHub Actions, on a Stellar network inside the job. Copy its workflow.

## Repositories

| Repository | What it holds |
|---|---|
| `mintmare` | The runner, adapters, shared public set, results |
| `mintmare-contracts` | `OddCoin`, `Desk`, the two example escrows |
| `mintmare-testkit` | The same behaviours for unit tests, with no network |

## The settings file

`mintmare init --wasm your_contract.wasm` reads your contract and writes `mintmare.toml`: which function takes
the deposit, which one pays out, and what to pass them. It guesses from names and writes `TODO` where it
cannot, so read it before you use it. The rules are in [BUILD.md](BUILD.md), section 10.

## Getting money back

Can the payer still get their money back if they are frozen, or closed their trustline, after paying in? Add
`[refund]` to the settings file and three more rows ask: `REFUND` with nothing wrong, `REFUND-FROZEN` and
`REFUND-NOTRUST`. A refund that fails while the payer cannot be paid is fine, as long as they can have the money
once they can be paid again.

```toml
[refund]
fn = "refund"
as = "payer"
wait = "60"                # only if refunds open later: seconds to wait after the deposit
[refund.args]
bounty_id = "{id}"

[refund.claim]             # only if a failed refund is saved for the payer to collect
fn = "claim_maintainer"
as = "payer"
[refund.claim.args]
maintainer = "{payer}"
bounty_id = "{id}"
```

For a contract with a deadline, pass `"{deadline}"`: an hour from now, or `wait` seconds from now in the refund
rows.

## Trying the tokens by hand

A shared set of nine of the tokens is on testnet (not yet `LIAR`, `GROWS` or `HUGE`). A contract called Desk is the admin of all of them and lets
**anyone** use that role, so anyone can freeze or claw back anyone's test balance. Use it to see how a token
behaves, not to test your contract: `mintmare run` makes its own tokens for that.

`mintmare shared` prints every address, as does [shared/registry.json](shared/registry.json).

### Freeze an account

You need the [Stellar command line](https://developers.stellar.org/docs/tools/cli), version 30 or newer. These
commands work in PowerShell, bash and zsh. Run them one at a time.

Make two accounts, and let both hold `FROZEN`:

```sh
stellar keys generate alice --network testnet --fund
stellar keys generate bob --network testnet --fund
stellar tx new change-trust --source-account alice --network testnet --line FROZEN:GASHJBTVVXMUD4S5ERLX6KOKCJLXZQKNSJEBAHSL6HAWQBKKFOWQ4UHI
stellar tx new change-trust --source-account bob --network testnet --line FROZEN:GASHJBTVVXMUD4S5ERLX6KOKCJLXZQKNSJEBAHSL6HAWQBKKFOWQ4UHI
```

Give `alice` 100 tokens (they have 7 decimals) and send 1 to `bob`. This works:

```sh
stellar contract invoke --network testnet --source-account alice --id CDSP5P6EDEO6B3E26LXBNXGLC26T26HEMDF6ZJCONOKRPUK43NYD4XY7 -- drip --asset CAAXR5I3QK2BKQFW5TRRYOHU2D6RBOLFKA7YCYJJLZAA5GYB3GXBBZ3R --to alice --amount 1000000000
stellar contract invoke --network testnet --source-account alice --id CAAXR5I3QK2BKQFW5TRRYOHU2D6RBOLFKA7YCYJJLZAA5GYB3GXBBZ3R -- transfer --from alice --to bob --amount 10000000
```

Now freeze `alice`, and send again:

```sh
stellar contract invoke --network testnet --source-account alice --id CDSP5P6EDEO6B3E26LXBNXGLC26T26HEMDF6ZJCONOKRPUK43NYD4XY7 -- freeze --asset CAAXR5I3QK2BKQFW5TRRYOHU2D6RBOLFKA7YCYJJLZAA5GYB3GXBBZ3R --who alice
stellar contract invoke --network testnet --source-account alice --id CAAXR5I3QK2BKQFW5TRRYOHU2D6RBOLFKA7YCYJJLZAA5GYB3GXBBZ3R -- transfer --from alice --to bob --amount 10000000
```

The last command fails with `Error(Contract, #11)`: a frozen account can neither send nor receive. Undo it, and
sending works again:

```sh
stellar contract invoke --network testnet --source-account alice --id CDSP5P6EDEO6B3E26LXBNXGLC26T26HEMDF6ZJCONOKRPUK43NYD4XY7 -- thaw --asset CAAXR5I3QK2BKQFW5TRRYOHU2D6RBOLFKA7YCYJJLZAA5GYB3GXBBZ3R --who alice
stellar contract invoke --network testnet --source-account alice --id CAAXR5I3QK2BKQFW5TRRYOHU2D6RBOLFKA7YCYJJLZAA5GYB3GXBBZ3R -- transfer --from alice --to bob --amount 10000000
```

### The other things Desk can do

Put these after `stellar contract invoke --network testnet --source-account alice --id CDSP5P6EDEO6B3E26LXBNXGLC26T26HEMDF6ZJCONOKRPUK43NYD4XY7 --`, with a token's address as `--asset`.

| Function | What it does | Works on |
|---|---|---|
| `drip --asset .. --to .. --amount ..` | Mints new tokens | Every token |
| `freeze --asset .. --who ..` | Freezes an account or a contract | `FROZEN`, `CLAWBACK`, `GATED` |
| `thaw --asset .. --who ..` | Unfreezes, or approves a new holder | `FROZEN`, `CLAWBACK`, `GATED` |
| `claw --asset .. --from .. --amount ..` | Takes tokens back | `CLAWBACK` |
| `trap --asset CA7L3GYNK6V2Y6NZKOW5JJFWNTELKWS4SHWDSUH6X4YNQVSSORUZBBPJ` | Every transfer of `TRAP` now crashes | `TRAP` |
| `calm --asset CA7L3GYNK6V2Y6NZKOW5JJFWNTELKWS4SHWDSUH6X4YNQVSSORUZBBPJ` | `TRAP` works again | `TRAP` |

`GOOD`, `NOTRUST`, `FROZEN`, `CLAWBACK` and `GATED` are real Stellar assets, so an account needs a trustline before
it can hold one. The others are custom tokens and need none.

## Running it

```sh
mintmare run                        # every token, using mintmare.toml
mintmare run --only FROZEN,FEE      # some of them; GOOD always runs
```

Here `mintmare` means `npx mintmare@0.4.0`. From a copy of this repository, use `node runner/dist/cli.js`, after
`pnpm install && pnpm build` in `runner`. A full run takes several minutes on testnet. It prints one line for each token, with the numbers
behind every FAIL, and writes `.mintmare/report.json` with the transaction links.

Exit code 0 means no FAIL, 1 at least one FAIL, 2 bad settings or your contract failing with a normal token,
3 network trouble. A network problem is never reported as a FAIL.

## Working on the runner

Needs Node 22.18 or newer and pnpm 10.

```sh
cd runner
pnpm install
pnpm lint && pnpm typecheck && pnpm test   # no network
pnpm gate:m1                               # on testnet: freeze a user, see error 11
pnpm gate:m3                               # on testnet: list the set, then check every token
pnpm gate:m5                               # on testnet: both examples against the expected table, twice
pnpm test:net                              # every test that needs testnet
```

## Licence

[Apache-2.0](LICENSE)
