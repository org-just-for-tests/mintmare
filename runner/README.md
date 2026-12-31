# mintmare

Deliberately misbehaving Stellar tokens, plus one command that throws them at your smart contract and shows
which ones break it. Testnet and local network only, never mainnet.

_Your contract works with a good token. Try these._

## Try it

You need Node 22.12 or newer. In an empty folder, download an escrow that is broken on purpose and its settings
file, then run it against a token that freezes a payee. In Windows PowerShell, type `curl.exe` instead of `curl`.

```sh
curl -LO https://raw.githubusercontent.com/org-just-for-tests/mintmare/0.4.0/runner/test/fixtures/example-careless.wasm
curl -LO https://raw.githubusercontent.com/org-just-for-tests/mintmare/0.4.0/adapters/example-careless.toml
npx mintmare@0.4.0 run --config example-careless.toml --only FROZEN
```

It takes about two minutes, and the first time `npx` also downloads about 100 MB. It makes its own tokens and
accounts on testnet and prints:

```text
  GOOD      PASS
  FROZEN    FAIL  good got 0 of 500 in the payout with `bad` in trouble  K2
```

One frozen account stopped everyone else from being paid. Leave out `--only` to try all twelve tokens and the refunds, which takes
several minutes. `npx mintmare@0.4.0 list` describes them.

## Your own contract

```sh
npx mintmare@0.4.0 init --wasm your_contract.wasm   # writes mintmare.toml
npx mintmare@0.4.0 run
```

`init` guesses from names which function takes the deposit and which pays out, and writes `TODO` where it
cannot. Read the file before you run it. It fits contracts where one account deposits and one or two are paid.

If your contract can give the money back, `[refund]` in that file adds three rows: a refund with nothing wrong,
one to a frozen payer, and one to a payer who closed their trustline.

Exit code 0 means no FAIL, 1 at least one FAIL, 2 bad settings or your contract failing with a normal token,
3 network trouble. A network problem is never reported as a FAIL. `--network local` runs against a Stellar
network on your own machine or CI job, where a full run takes about a minute and a half. The details and transaction links are in
`.mintmare/report.json`.

A FAIL can also mean the settings file is wrong, so check it against your contract before you report anything.

## More

A GitHub Actions example, the rules behind each verdict, and tokens you can try by hand are in
[the repository](https://github.com/org-just-for-tests/mintmare#readme).

Apache-2.0
