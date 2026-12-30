# Mintmare

Deliberately misbehaving Stellar tokens, plus one command that throws them at your smart contract and
shows which ones break it. Testnet and local network only, never mainnet.

*Your contract works with a good token. Try these.*

**Status: Milestone 5b.** `mintmare-testkit` has four of the tokens for Rust unit tests. `mintmare run` works on testnet, and on the two example escrows it gives the
expected results. It has been run against two real escrows by other teams, with results not yet published. Nothing is on npm.
The plan is in [BUILD.md](BUILD.md).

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

## Running it

```sh
mintmare run                        # every token, using mintmare.toml
mintmare run --only FROZEN,FEE      # some of them; GOOD always runs
```

Until the npm package is published, `mintmare` means `node runner/dist/cli.js`, after `pnpm install && pnpm build`
in `runner`. A full run takes several minutes on testnet. It prints one line for each token, with the numbers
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
pnpm gate:m3                               # on testnet: list the set, then check all nine tokens
pnpm gate:m5                               # on testnet: both examples against the expected table, twice
pnpm test:net                              # every test that needs testnet
```

## Licence

[Apache-2.0](LICENSE)
