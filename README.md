# Mintmare

Deliberately misbehaving Stellar tokens, plus one command that throws them at your smart contract and
shows which ones break it. Testnet and local network only, never mainnet.

*Your contract works with a good token. Try these.*

**Status: Milestone 3.** All nine test tokens work on testnet and `mintmare list` describes them. It does not
test your contract yet. The plan is in [BUILD.md](BUILD.md).

## Repositories

| Repository | What it holds |
|---|---|
| `mintmare` | The runner, adapters, shared public set, results |
| `mintmare-contracts` | `OddCoin`, `Desk`, the two example escrows |
| `mintmare-testkit` | The same behaviours for unit tests, with no network |

## Working on the runner

Needs Node 22.18 or newer and pnpm 10.

```sh
cd runner
pnpm install
pnpm lint && pnpm typecheck && pnpm test   # no network
pnpm gate:m1                               # on testnet: freeze a user, see error 11
pnpm gate:m3                               # on testnet: list the set, then check all nine tokens
pnpm test:net                              # on testnet: the ways a contract call can end
```

## Licence

[Apache-2.0](LICENSE)
