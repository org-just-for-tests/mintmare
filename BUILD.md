# Mintmare: BUILD.md

> **Mintmare** is a set of deliberately misbehaving Stellar tokens, plus one command that throws them at your smart
> contract and shows which ones break it. One token takes a fee, one freezes your user, one is pulled back by its
> issuer, one says "paid" and moves nothing. Real assets can do most of these things.
> The name is "mint" plus "nightmare".

Version of this document: 30 December 2026. Target release: **0.1.0**. Network: Stellar **testnet** and local. Never mainnet.

---

## 0. How to use this file

1. Keep the three repositories (section 7) as folders side by side. This file lives at the root of the `mintmare` one.
2. Do the setup in section 17 first. Your current Stellar command-line tool is too old for this project.
3. Open Claude Code in the folder that holds all three and paste the **first prompt** below.
4. Work one milestone at a time (section 14). Each ends with a **gate**: commands that must pass before the next starts.

**First prompt**

```text
Read mintmare/BUILD.md from start to finish before writing anything. Create CLAUDE.md in each of the three repositories with the exact content in section 16.
Then do Milestone 0 only. Run its gate, show me the output, and stop. Do not start Milestone 1 until I say so.
If something in BUILD.md turns out to be wrong or impossible, tell me and propose an edit to BUILD.md before you code around it.
```

**Every later session**

```text
Read mintmare/BUILD.md and CLAUDE.md, run the gate of the last finished milestone to confirm it still passes, then do the next milestone. Stop at its gate.
```

**Rules for every session**

- `BUILD.md` is the source of truth. When a decision changes, edit this file first, then the code.
- The bad tokens are tested as carefully as normal ones. A token that is bad in the *wrong* way gives false results.
- A FAIL must always come with the numbers that prove it.
- Do not add anything from the non-goals list (section 3).

---

## 1. The product in plain words

**The problem.** Most contracts are tested with one well-behaved token. Then a real one arrives. The winner has not opted in to the asset, or the issuer froze somebody, and one failed payment blocks everyone else's money.

**The idea.** Ethereum developers have a famous list of strange tokens, [weird-erc20](https://github.com/d-xo/weird-erc20), with about 1,700 stars. Stellar has its own strange behaviours, and they come from the network itself: trustlines, freezing, clawback and approval. I searched for a shared Stellar version and found none.

**Who it is for**

| User | What they get |
|---|---|
| A team building an escrow, pool, payout or lending contract | One command before release, and in CI |
| An auditor | A quick first pass with evidence |
| A maintainer | Ready-made issues with a way to reproduce them |

**One-line pitch:** *Your contract works with a good token. Try these.*

**A real example, found while writing this file.** `Soroban-escrow/escrow-contracts` had an issue asking `fund_bounty` to check how much money really arrived. A fix was merged on 19 November 2026 (pull request 158). On 22 November, a merge commit (`f722c9f6d`) dropped the check while combining branches. At commit `ca5d255e02` the check is still missing, and the issue is still closed. A test that runs on every change would have caught it that day. Only tokens that an admin allows can be used there, which limits the risk, but the protection the team believes it has is gone.

---

## 2. Facts checked on 28 December 2026

### 2.1 What was proven

A small test project was written and run with `soroban-sdk` 30.1.0. **All 21 tests passed**, including tests of the exact code printed in section 8. It had a careless escrow and a careful one.

| Behaviour | Careless escrow | Careful escrow |
|---|---|---|
| Payee has no trustline | Whole payout fails with error 13. The good payee gets **0** | Good payee gets 500, the other is saved for later |
| Payee is frozen | Whole payout fails (error 11) | Good payee gets 500. After unfreezing, the claim pays 500 |
| Issuer claws back 400 of 1,000 | Books say 1,000, real balance is 600, payout fails (error 10) | Splits what is left: 300 and 300 |
| Token takes a 1% fee | Books say 1,000, real balance is 990, payout fails | Records 990 |
| Contract not approved by the issuer | Deposit refused (error 11), nothing changes | The same, and works after approval |
| Nothing arrives, but the token says OK | Books say 1,000, real balance is **0** | Refuses the deposit and rolls back |
| Token crashes on payout | Payout fails, books unchanged, paying again works once it is fixed | Both shares saved, both claims pay later |
| 0 or 18 decimals | not tested | Pays 500 and 501 from 1,001, nothing left behind |
| Token calls back into the contract | Stopped by the network itself | the same |

The re-entry row matters: **Soroban does not allow a contract to be re-entered**, so the classic Ethereum re-entrancy token is not in our set.

These were tests in a simulated ledger. The testnet runner in section 9 was **type-checked, not run**. Milestone 1 proves it.

### 2.2 Error numbers from Stellar's built-in asset contract

| Number | Meaning |
|---|---|
| 2 | Tried to freeze, but the asset does not allow freezing |
| 6 | The account does not exist |
| 10 | Balance too low, or cannot be clawed back |
| 11 | Balance is not authorised: frozen, or never approved |
| 12 | Amount too large for an account (more than 64 bits) |
| 13 | No trustline |

A **trustline** is an account's opt-in to hold an asset. Contracts do not need one. Accounts do.

### 2.3 Issuer flags

| Flag | Value | Effect |
|---|---|---|
| AUTH_REQUIRED | 1 | Holders need approval first |
| AUTH_REVOCABLE | 2 | The issuer can freeze holders |
| AUTH_IMMUTABLE | 4 | Flags can never change. **We never use it** |
| AUTH_CLAWBACK_ENABLED | 8 | The issuer can take tokens back. Needs REVOCABLE |

**Two traps**

1. Flags belong to the **issuer account**, not to the asset. So every bad behaviour needs its own issuer.
2. Clawback works only on trustlines and balances created **after** the flag was set. Set flags first, always.

### 2.4 Tools and networks

| Item | Value |
|---|---|
| soroban-sdk | 30.1.0 |
| stellar-cli | 30.1.0. SDK 30 contracts must be built with version 30 or newer. **Your Windows PC has 28.1.0** |
| @stellar/stellar-sdk | 17.5.0, needs Node 22.12 or newer. Building the runner and running its scripts needs 22.18 (tsup 9.0.0, and Node running TypeScript) |
| Rust | 1.99.1 with the `wasm32v1-none` target. Your PC has 1.100.0 and the target. `rust-toolchain.toml` pins 1.99.1, and rustup downloads it on first use |
| Testnet RPC | `https://soroban-testnet.stellar.org` |
| Testnet passphrase | `Test SDF Network ; September 2015` |
| Testnet faucet | `https://friendbot.stellar.org`, rate limited, gives 10,000 test XLM |
| Local network | `docker run -i -p 8000:8000 stellar/quickstart --local`, RPC at `http://localhost:8000/rpc`, faucet at `http://localhost:8000/friendbot`, passphrase `Standalone Network ; February 2017` |
| Testnet resets | Two to four times a year, at least two weeks' notice, everything is erased. No 2027 dates were published yet |

---

## 3. Scope

### In 0.1

- Eight bad behaviours and one well-behaved control.
- A command that deploys fresh copies of your contract for each one, runs deposit and payout, and prints PASS, FAIL, NOTE, SKIP or ERROR with numbers.
- A small settings file (an "adapter") that says how to call your contract. No code needed.
- Testnet and local network.
- Ready adapters for two real open-source contracts.
- A shared public set of the same tokens on testnet, for trying by hand.
- A GitHub Actions example.
- `mintmare-testkit`, a Rust library with `GOOD`, `FROZEN`, `FEE` and `NOOP` for unit tests with no network.

### Not in 0.1 (do not build)

- **No mainnet.** The program refuses to start if the network passphrase is the public one.
- No website or dashboard.
- No code scanning, fuzzing or formal proofs.
- No upgrade or interface comparison. Good tools exist for that.
- No hostile price oracles or fake contracts. Tokens only.
- No testkit behaviours beyond those four. The other five come in 0.2 (section 20).
- No automatic issues on other people's repositories.
- No contracts that need others deployed beside them, or that take deposits from several people (section 20).

### Definition of done

- [ ] The control passes on all adapters. If it does not, the adapter is wrong.
- [ ] The careless example fails and the careful example passes, exactly as in section 12.
- [ ] Two runs in a row give the same verdicts.
- [ ] The two real adapters work, and every FAIL was confirmed by hand.
- [ ] The testkit's four behaviours give the outcomes in section 12 for both examples.
- [ ] A person who did not build it writes an adapter for their own contract in under 30 minutes.

---

## 4. Locked decisions

| Decision | Choice | Why |
|---|---|---|
| Real assets where possible | Four behaviours use the **real** built-in asset contract with issuer flags | They are exactly what users will meet |
| Custom tokens | One contract, `OddCoin`, with a behaviour setting | One thing to test well, not four |
| Test isolation | **Every run makes its own assets and accounts** | On a shared set, a stranger could unfreeze your test user halfway |
| Fresh contract per behaviour and payee order | Upload the WASM once, deploy it 20 times: 8 ids x 2 payee orders, plus `DECIMALS` x 2 orders x 2 decimal settings. A contract that pays one person needs 10 | No leftovers between tests |
| Runner | TypeScript command, `npx mintmare` | The JavaScript SDK reads argument types from your contract itself |
| Adapter format | TOML | Rust developers already know it |
| Licence | Apache-2.0 | Same as the first two test projects |
| Three repositories | `mintmare`, `mintmare-contracts`, `mintmare-testkit`, in the `mintmare` GitHub organisation | Each has its own code and language setup |
| Adapters | They stay in `mintmare`, next to the runner | They are short settings files and change with the adapter format |
| Contracts into the runner | Built WASM files are copied into `mintmare`, with a manifest of source tag, commit and SHA-256 | CI needs no access to another repository, and the hash shows what was shipped |
| Contracts into the testkit | Cargo git dependency on `mintmare-contracts`, pinned to one commit. No crates.io release in 0.1 | crates.io does not accept git dependencies, so publishing there needs `OddCoin` published first |

**npm versions seen on 28 December 2026:** typescript 7.1.2, commander 15.1.0, zod 4.6.7, vitest 5.1.2, tsup 9.0.0, @biomejs/biome 2.6.12. Also `smol-toml`. Pin exact versions and commit every lockfile. The name `mintmare` was free on npm, crates.io, GitHub and as `mintmare.com` on 30 December 2026. The GitHub organisation was created that day.

---

## 5. The set

| Id | What it does | Made with | What a good contract does |
|---|---|---|---|
| `GOOD` | Nothing strange | Real asset, no flags | Works. This is the control |
| `NOTRUST` | One payee never opted in | Real asset | Pays the others, keeps the failed share claimable |
| `FROZEN` | One payee is frozen after the deposit | Real asset, flag 2 | The same |
| `CLAWBACK` | The issuer takes 40% from your contract after the deposit | Real asset, flags 2 + 8 | Does not lock everyone out |
| `GATED` | Your contract is not approved to hold it | Real asset, flags 1 + 2 | Refuses the deposit cleanly |
| `FEE` | 1% disappears in every transfer | `OddCoin` | Records what arrived, or refuses |
| `NOOP` | Says OK, moves nothing | `OddCoin` | Notices that nothing arrived |
| `DECIMALS` | 0 decimals, then 18, with an amount that does not split evenly | `OddCoin` | No rounding loss, no overflow |
| `TRAP` | Works on deposit, crashes on payout | `OddCoin` | Does not lose track of the money |
| `LIAR` | Normal on deposit, then says OK and moves nothing (M11) | `OddCoin` | Notices, and still owes the money |
| `GROWS` | The contract's balance grows by 10% on its own (M11) | `OddCoin` | Pays everyone as usual |
| `HUGE` | A deposit of 10^35 base units (M11) | `OddCoin` | Pays it out, or refuses it |

**How likely are these in real life?** The first four real-asset cases are ordinary Stellar features. Fee-taking tokens, NOOP, TRAP, LIAR, GROWS and HUGE are rarer and usually need someone to accept a custom token. Say this in the README and in results, so nobody treats every FAIL as an emergency.

---

## 6. Architecture

```text
  your contract.wasm     mintmare.toml (adapter)
            \               /
             v             v
        +------------------------+
        |  runner (TypeScript)   |
        |  1 check settings      |
        |  2 fund one account    |
        |  3 create the others   |
        |  4 upload your WASM    |
        +-----------+------------+
                    |  one lane per behaviour, in parallel
   +--------+-------+--------+---------+
   v        v                v         v
 GOOD    NOTRUST    ...     FEE      TRAP
   each lane: issuer, payer, two payees, asset, two fresh copies of your contract
   setup -> deposit -> trouble -> payout -> trouble ends -> claim
                    |
                    v
      read real balances after every step
                    |
                    v
        checks K1 to K6 -> verdict -> table, JSON, exit code
```

**Three rules that shape the code**

1. The runner trusts **real balances from the token**, never what your contract says about itself.
2. One lane failing or crashing never stops the others.
3. Most failures appear while a call is being **simulated**, before anything is sent. That is a normal result, not a crash of the runner.

---

## 7. Repositories and layout

| Repository | Language | What it holds |
|---|---|---|
| `mintmare/mintmare` | TypeScript | The runner, adapters, shared public set, results, this file |
| `mintmare/mintmare-contracts` | Rust | `OddCoin`, `Desk`, the two example escrows |
| `mintmare/mintmare-testkit` | Rust | The same behaviours for unit tests, with no network |

All three are public, with a README and the licence.

```text
mintmare/
  BUILD.md  CLAUDE.md  README.md  LICENSE  SECURITY.md  CHANGELOG.md
  runner/
    package.json  tsconfig.json  biome.json
    scripts/           # freeze.ts (the M1 gate, testnet) and gate-m5.ts (testnet, or local in CI)
    src/
      cli.ts
      net.ts           # networks, mainnet block, send, call
      accounts.ts      # faucet, creating accounts, keys in memory only
      assets.ts        # makes each bad asset
      set.ts           # the set in plain words, for `list`
      adapter.ts       # reads and checks the TOML
      coerce.ts        # turns settings into contract argument types
      init.ts          # writes a starting adapter
      lane.ts          # one behaviour from start to finish
      checks.ts        # K1 to K6
      report.ts        # table, JSON
      run.ts           # `mintmare run`: the lanes, three at a time
      program.ts       # the commands
      shared.ts        # the shared public set: making it and keeping it alive
    wasm/{oddcoin.wasm,desk.wasm,manifest.json}
    test/fixtures/     # the probe, shapes and the two example escrows as WASM, with manifest.json
    test/fake-chain.ts # the set and the two escrows in memory, for whole runs with no network
    test/net/          # tests that need a network: pnpm test:net
  adapters/{bounty-escrow,sororail-escrow,example-careless,example-careful}.toml
  shared/{deploy.ts,registry.json}
  docs/results/
  .github/workflows/{ci,shared-set}.yml

mintmare-contracts/
  CLAUDE.md  README.md  LICENSE  SECURITY.md
  Cargo.toml  Cargo.lock  rust-toolchain.toml
  contracts/
    oddcoin/          src/{lib,test}.rs
    desk/             src/{lib,test}.rs
    example-careless/ src/{lib,test}.rs
    example-careful/  src/{lib,test}.rs
    probe/            src/{lib,test}.rs   # test contract: `call`, and holding tokens in the self-test
    shapes/           src/{lib,test}.rs   # test contract: every argument type, for `coerce.ts`
    escrow-tests/     src/{lib,table,reentry,ledger}.rs   # every row of section 2.1, both escrows
  .github/workflows/ci.yml

mintmare-testkit/
  CLAUDE.md  README.md  LICENSE
  Cargo.toml  Cargo.lock  rust-toolchain.toml
  src/{lib,good,notrust,frozen,clawback,gated,fee,noop,decimals,trap}.rs
  tests/
  .github/workflows/ci.yml
```

**Moving a contract change across.** Tag `mintmare-contracts`, build, copy the WASM files into `mintmare`, and update `manifest.json`. CI in `mintmare` fails if a file does not match its hash. Then move the testkit's pinned commit.

---

## 8. The contracts

Sections 8.1 to 8.4 live in `mintmare-contracts`. This code was compiled and tested against `soroban-sdk` 30.1.0. Use it as the starting point. Build each contract crate as `crate-type = ["cdylib", "rlib"]`, so the testkit can use it.

### 8.1 OddCoin

```rust
#![no_std]
use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, panic_with_error, token::TokenInterface,
    Address, Env, MuxedAddress, String,
};

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Behaviour {
    Normal,
    /// Keeps this many basis points of every transfer.
    Fee(u32),
    /// Returns success and moves nothing.
    Noop,
    /// Crashes on every transfer.
    Trap,
}

#[contracterror]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    NegativeAmount = 1,
    InsufficientBalance = 2,
    InsufficientAllowance = 3,
    Trapped = 4,
    BadFee = 5,
}

#[contracttype]
#[derive(Clone)]
enum Key {
    Admin,
    Decimals,
    Symbol,
    Behaviour,
    Balance(Address),
    Allowance(Address, Address),
}

#[contracttype]
#[derive(Clone)]
struct Allowance {
    amount: i128,
    live_until: u32,
}

#[contract]
pub struct OddCoin;

fn balance_of(e: &Env, who: &Address) -> i128 {
    e.storage().persistent().get(&Key::Balance(who.clone())).unwrap_or(0)
}

fn set_balance(e: &Env, who: &Address, amount: i128) {
    e.storage().persistent().set(&Key::Balance(who.clone()), &amount);
}

fn check_amount(e: &Env, amount: i128) {
    if amount < 0 {
        panic_with_error!(e, Error::NegativeAmount);
    }
}

fn debit(e: &Env, who: &Address, amount: i128) {
    check_amount(e, amount);
    let balance = balance_of(e, who);
    if balance < amount {
        panic_with_error!(e, Error::InsufficientBalance);
    }
    set_balance(e, who, balance - amount);
}

fn move_tokens(e: &Env, from: &Address, to: &Address, amount: i128) {
    let behaviour: Behaviour = e.storage().instance().get(&Key::Behaviour).unwrap();
    let fee = match behaviour {
        Behaviour::Normal => 0,
        Behaviour::Fee(bps) => amount * i128::from(bps) / 10_000,
        Behaviour::Noop => return,
        Behaviour::Trap => panic_with_error!(e, Error::Trapped),
    };
    debit(e, from, amount);
    set_balance(e, to, balance_of(e, to) + amount - fee);
}

fn read_allowance(e: &Env, from: &Address, spender: &Address) -> Allowance {
    let none = Allowance { amount: 0, live_until: 0 };
    let key = Key::Allowance(from.clone(), spender.clone());
    let found: Allowance = e.storage().temporary().get(&key).unwrap_or(none.clone());
    if found.live_until < e.ledger().sequence() { none } else { found }
}

fn spend_allowance(e: &Env, from: &Address, spender: &Address, amount: i128) {
    check_amount(e, amount);
    let mut allowance = read_allowance(e, from, spender);
    if allowance.amount < amount {
        panic_with_error!(e, Error::InsufficientAllowance);
    }
    allowance.amount -= amount;
    e.storage().temporary().set(&Key::Allowance(from.clone(), spender.clone()), &allowance);
}

fn check_behaviour(e: &Env, behaviour: Behaviour) {
    if let Behaviour::Fee(bps) = behaviour {
        if bps > 10_000 {
            panic_with_error!(e, Error::BadFee);
        }
    }
}

#[contractimpl]
impl OddCoin {
    pub fn __constructor(e: Env, admin: Address, symbol: String, decimals: u32, behaviour: Behaviour) {
        check_behaviour(&e, behaviour);
        let store = e.storage().instance();
        store.set(&Key::Admin, &admin);
        store.set(&Key::Symbol, &symbol);
        store.set(&Key::Decimals, &decimals);
        store.set(&Key::Behaviour, &behaviour);
    }

    pub fn mint(e: Env, to: Address, amount: i128) {
        Self::admin(e.clone()).require_auth();
        check_amount(&e, amount);
        set_balance(&e, &to, balance_of(&e, &to) + amount);
    }

    pub fn set_behaviour(e: Env, behaviour: Behaviour) {
        Self::admin(e.clone()).require_auth();
        check_behaviour(&e, behaviour);
        e.storage().instance().set(&Key::Behaviour, &behaviour);
    }

    pub fn admin(e: Env) -> Address {
        e.storage().instance().get(&Key::Admin).unwrap()
    }
}

#[contractimpl(contracttrait)]
impl TokenInterface for OddCoin {
    fn allowance(e: Env, from: Address, spender: Address) -> i128 {
        read_allowance(&e, &from, &spender).amount
    }

    fn approve(e: Env, from: Address, spender: Address, amount: i128, live_until_ledger: u32) {
        from.require_auth();
        check_amount(&e, amount);
        let value = Allowance { amount, live_until: live_until_ledger };
        e.storage().temporary().set(&Key::Allowance(from, spender), &value);
    }

    fn balance(e: Env, id: Address) -> i128 {
        balance_of(&e, &id)
    }

    fn transfer(e: Env, from: Address, to: MuxedAddress, amount: i128) {
        from.require_auth();
        check_amount(&e, amount);
        move_tokens(&e, &from, &to.address(), amount);
    }

    fn transfer_from(e: Env, spender: Address, from: Address, to: Address, amount: i128) {
        spender.require_auth();
        spend_allowance(&e, &from, &spender, amount);
        move_tokens(&e, &from, &to, amount);
    }

    fn burn(e: Env, from: Address, amount: i128) {
        from.require_auth();
        debit(&e, &from, amount);
    }

    fn burn_from(e: Env, spender: Address, from: Address, amount: i128) {
        spender.require_auth();
        spend_allowance(&e, &from, &spender, amount);
        debit(&e, &from, amount);
    }

    fn decimals(e: Env) -> u32 {
        e.storage().instance().get(&Key::Decimals).unwrap()
    }

    fn name(e: Env) -> String {
        String::from_str(&e, "Mintmare test token")
    }

    fn symbol(e: Env) -> String {
        e.storage().instance().get(&Key::Symbol).unwrap()
    }
}
```

**Added in M2.** The code above was the starting point. The finished contract is in `mintmare-contracts/contracts/oddcoin`.

- Standard token events (`soroban-token-sdk` 30.0.0). They say what really happened to the balances: a fee is a `transfer` of what arrived plus a `burn` of the fee, and `Noop` emits nothing.
- Balances and settings are kept alive for 30 days from the last write. An allowance lives until its expiry ledger.
- `approve` refuses an expiry in the past, with a new error `BadExpiry = 6`, as other tokens do.
- Overflow checks are on in the release profile.

### 8.2 The careful escrow (the example that passes)

```rust
#![no_std]
use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, token::TokenClient, Address, Env, Vec,
};

#[contracterror]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    NothingReceived = 1,
    NothingOwed = 2,
    NotFunded = 3,
    StillBlocked = 4,
    AlreadyFunded = 5,
    NoPayees = 6,
}

#[contracttype]
enum Key {
    Payer,
    Token,
    Held,
    Owed(Address),
}

/// Sends `amount` and says whether it really left. A token can answer OK and move nothing.
fn send(client: &TokenClient, from: &Address, to: &Address, amount: i128) -> bool {
    let before = client.balance(from);
    let answered = matches!(client.try_transfer(from, to, &amount), Ok(Ok(())));
    answered && before - client.balance(from) >= amount
}

#[contract]
pub struct CarefulEscrow;

#[contractimpl]
impl CarefulEscrow {
    /// Records what arrived, not what was promised.
    pub fn deposit(e: Env, token: Address, from: Address, amount: i128) -> Result<i128, Error> {
        from.require_auth();
        if e.storage().instance().has(&Key::Token) {
            return Err(Error::AlreadyFunded);
        }
        let client = TokenClient::new(&e, &token);
        let me = e.current_contract_address();
        let before = client.balance(&me);
        client.transfer(&from, &me, &amount);
        let received = client.balance(&me) - before;
        if received <= 0 {
            return Err(Error::NothingReceived);
        }
        let store = e.storage().instance();
        store.set(&Key::Payer, &from);
        store.set(&Key::Token, &token);
        store.set(&Key::Held, &received);
        Ok(received)
    }

    /// Splits equally. One bad payee never blocks the others. Returns how many shares were saved
    /// for later.
    pub fn payout(e: Env, payees: Vec<Address>) -> Result<u32, Error> {
        let store = e.storage().instance();
        let payer: Address = store.get(&Key::Payer).ok_or(Error::NotFunded)?;
        payer.require_auth();
        if payees.is_empty() {
            return Err(Error::NoPayees);
        }
        let token: Address = store.get(&Key::Token).ok_or(Error::NotFunded)?;
        let held: i128 = store.get(&Key::Held).ok_or(Error::NotFunded)?;
        let client = TokenClient::new(&e, &token);
        let me = e.current_contract_address();

        // the issuer may have clawed some back
        let available = held.min(client.balance(&me));
        store.set(&Key::Held, &0i128);

        let count = i128::from(payees.len());
        let mut left = available;
        let mut deferred = 0u32;
        for (i, payee) in payees.iter().enumerate() {
            let last = i as i128 == count - 1;
            let share = if last { left } else { available / count };
            left -= share;
            if !send(&client, &me, &payee, share) {
                let key = Key::Owed(payee);
                let already: i128 = e.storage().persistent().get(&key).unwrap_or(0);
                e.storage().persistent().set(&key, &(already + share));
                deferred += 1;
            }
        }
        Ok(deferred)
    }

    /// Gives the payer back what is held. A payer who cannot be paid now can `claim` it later.
    /// Returns how many refunds were saved for later: 0 or 1.
    pub fn refund(e: Env) -> Result<u32, Error> {
        let store = e.storage().instance();
        let payer: Address = store.get(&Key::Payer).ok_or(Error::NotFunded)?;
        payer.require_auth();
        let token: Address = store.get(&Key::Token).ok_or(Error::NotFunded)?;
        let held: i128 = store.get(&Key::Held).ok_or(Error::NotFunded)?;
        let client = TokenClient::new(&e, &token);
        let me = e.current_contract_address();

        // the issuer may have clawed some back
        let available = held.min(client.balance(&me));
        store.set(&Key::Held, &0i128);

        if !send(&client, &me, &payer, available) {
            let key = Key::Owed(payer);
            let already: i128 = e.storage().persistent().get(&key).unwrap_or(0);
            e.storage().persistent().set(&key, &(already + available));
            return Ok(1);
        }
        Ok(0)
    }

    pub fn claim(e: Env, payee: Address) -> Result<i128, Error> {
        payee.require_auth();
        let key = Key::Owed(payee.clone());
        let owed: i128 = e
            .storage()
            .persistent()
            .get(&key)
            .ok_or(Error::NothingOwed)?;
        let token: Address = e
            .storage()
            .instance()
            .get(&Key::Token)
            .ok_or(Error::NotFunded)?;
        let me = e.current_contract_address();
        if !send(&TokenClient::new(&e, &token), &me, &payee, owed) {
            return Err(Error::StillBlocked);
        }
        e.storage().persistent().remove(&key);
        Ok(owed)
    }

    pub fn held(e: Env) -> i128 {
        e.storage().instance().get(&Key::Held).unwrap_or(0)
    }
}
```

Keep the lesson in the README: `try_transfer` returning OK does not prove money moved, which is why it looks at its own balance after every transfer (closed in M11; until then this gap was left on purpose). A token that also lies about balances would still fool it.

### 8.3 The careless escrow (the example that fails)

The same three functions, written the way many first versions are: `deposit` records `amount` without checking, `payout` calls `transfer` in a loop and gives the last payee the remainder, there is no `claim`. Its `refund` for the payer (added in M10) uses `try_transfer`, ignores the answer and writes the money off. It works out shares in basis points, multiplying before dividing, which overflows on a very large deposit (M11). (The remainder matters: without it, `DECIMALS` would fail.) Put a loud comment at the top: "Deliberately broken. Do not copy."

### 8.4 Desk (for the shared public set only)

The built-in asset contract lets only its admin mint, freeze and claw back. Desk becomes that admin and lets **anyone** do it, so people can try things by hand. It can also switch `TRAP` on and off (added in M7: without that, nobody could try `TRAP` on the shared set).

```rust
//! Testnet only. Holds the admin role of worthless test tokens and lets anyone use it.
#![no_std]
use soroban_sdk::{
    contract, contractclient, contracterror, contractimpl, contracttype, panic_with_error,
    token::{StellarAssetClient, TokenClient},
    Address, Env, String,
};

/// The same shape as OddCoin's.
#[contracttype]
pub enum Behaviour {
    Normal,
    Fee(u32),
    Noop,
    Trap,
}

#[contractclient(name = "SwitchClient")]
pub trait Switch {
    fn set_behaviour(e: Env, behaviour: Behaviour);
}

#[contracterror]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    NotTheTrapToken = 1,
}

#[contract]
pub struct Desk;

/// Only the token called TRAP can be switched, so nobody can turn FEE or NOOP into a good token.
fn switch(e: &Env, token: &Address, behaviour: Behaviour) {
    if TokenClient::new(e, token).symbol() != String::from_str(e, "TRAP") {
        panic_with_error!(e, Error::NotTheTrapToken);
    }
    SwitchClient::new(e, token).set_behaviour(&behaviour);
}

#[contractimpl]
impl Desk {
    pub fn drip(e: Env, asset: Address, to: Address, amount: i128) {
        StellarAssetClient::new(&e, &asset).mint(&to, &amount);
    }

    pub fn freeze(e: Env, asset: Address, who: Address) {
        StellarAssetClient::new(&e, &asset).set_authorized(&who, &false);
    }

    pub fn thaw(e: Env, asset: Address, who: Address) {
        StellarAssetClient::new(&e, &asset).set_authorized(&who, &true);
    }

    pub fn claw(e: Env, asset: Address, from: Address, amount: i128) {
        StellarAssetClient::new(&e, &asset).clawback(&from, &amount);
    }

    /// TRAP starts crashing on every transfer.
    pub fn trap(e: Env, asset: Address) {
        switch(&e, &asset, Behaviour::Trap);
    }

    /// TRAP works again.
    pub fn calm(e: Env, asset: Address) {
        switch(&e, &asset, Behaviour::Normal);
    }
}
```

**The shared set** (decided in M7)

| Token | Made with | The trouble, by hand |
|---|---|---|
| `GOOD` | Built-in asset contract, no flags | None |
| `NOTRUST` | Built-in, no flags | Send it to an account with no trustline |
| `FROZEN` | Built-in, flag 2 | `freeze`, `thaw` |
| `CLAWBACK` | Built-in, flags 2 + 8 | `claw` |
| `GATED` | Built-in, flags 1 + 2 | Nobody can hold it until `thaw` approves them |
| `FEE`, `NOOP` | `OddCoin` | Bad from the start |
| `DECIMALS0`, `DECIMALS18` | `OddCoin` | Only the number of decimals |
| `TRAP` | `OddCoin`, starting normal | `trap`, `calm` |

- Desk is the admin of all ten. Anyone can freeze or claw back anyone's test balance: that is the point, so do not rely on this set in a test. The runner makes its own.
- **One secret** gives everything: the deployer's secret key, `MINTMARE_SHARED_SECRET`. Each built-in asset has its own issuer, whose key is the SHA-256 of the secret and the token's name. Contracts are deployed with a fixed salt for each name. So after a testnet reset the same secret gives **the same addresses**, and `registry.json` does not change.
- The secret is kept as a GitHub secret and in `.mintmare/shared-secret` in the home folder. It is never put in a repository or printed.
- `shared/deploy.ts` is safe to run again. It creates only what is missing, and keeps every contract alive for 90 more days. It needs the secret only when something is missing.
- `.github/workflows/shared-set.yml` runs it every week. GitHub stops scheduled jobs in a public repository after 60 days with no activity; then start it by hand.
- `mintmare shared` prints the addresses in `registry.json`.

Setup: the issuer calls the asset contract's `set_admin(desk)`. No extra permission code is needed: when Desk calls the asset contract directly, the network accepts Desk as the caller. This was tested with fake permissions switched off.

### 8.5 Testkit (`mintmare-testkit`)

It gives a Rust test the tokens of the set inside the simulated ledger, with no network. A project adds it under `[dev-dependencies]`, pinned to one tag or commit. Version 0.1.0 has `good`, `frozen`, `fee` and `noop`. Version 0.2.0 (M9) adds the other five.

```rust
pub struct Token {
    pub address: Address, // pass this to your contract
}

impl Token {
    pub fn good(e: &Env) -> Token;     // built-in asset contract, no flags: the control
    pub fn notrust(e: &Env) -> Token;  // built-in, no flags
    pub fn frozen(e: &Env) -> Token;   // built-in, issuer can freeze
    pub fn clawback(e: &Env) -> Token; // built-in, issuer can freeze and claw back
    pub fn gated(e: &Env) -> Token;    // built-in, issuer must approve holders
    pub fn fee(e: &Env) -> Token;      // OddCoin: 1% of every transfer disappears
    pub fn noop(e: &Env) -> Token;     // OddCoin: says OK, moves nothing
    pub fn decimals(e: &Env, places: u32) -> Token; // OddCoin: normal, with 0 or 18 decimals
    pub fn trap(e: &Env) -> Token;     // OddCoin: normal until the trouble starts

    pub fn account(&self) -> Address;     // a person who can hold this token
    pub fn bad_account(&self) -> Address; // the person the trouble is for

    pub fn mint(&self, to: &Address, amount: i128);
    pub fn balance(&self, who: &Address) -> i128;
    pub fn start_trouble(&self, bad: &Address);
    pub fn end_trouble(&self, bad: &Address);
    pub fn claw_back(&self, from: &Address); // `clawback` only: takes 40% of what `from` holds
}
```

| Token | `start_trouble(bad)` | `end_trouble(bad)` |
|---|---|---|
| `frozen` | Freezes `bad` | Unfreezes `bad` |
| `notrust` | Nothing: `bad_account` has no trustline yet. Panics if `bad` has one | Opens `bad`'s trustline |
| `trap` | Every transfer of the token crashes | Transfers work again |
| The others | Nothing | Nothing |

So one test can be written once and run with every token: make people with `account` and `bad_account`, and after the deposit call `start_trouble(&bad)` and `claw_back(&contract)`.

- **`account` makes a real account**, with the trustline a built-in asset needs, approved for `gated`. `Address::generate` makes a contract address, which needs no trustline, so it cannot show `NOTRUST`, and `gated` will not mint to it.
- `bad_account` is the same as `account`, except that for `notrust` it has no trustline. A trustline cannot be removed in the simulated ledger, so `bad` opts in late, as in the runner.
- `gated` approves people and not contracts, so a deposit into a contract fails with error 11.
- **The testkit never mocks or changes authorisation.** Each token's admin is a small helper contract, and a contract's own calls need no signature. Whether your test mocks authorisation is up to you.
- Every `Token` is a new asset with its own issuer, with 7 decimals unless `decimals` says otherwise. Amounts are in base units.
- It needs `soroban-sdk` 30.1.0, the same version exactly. A project on an older SDK cannot pass its own `Env` to it, and none of the contracts in section 13 is on 30. Those projects use the runner, which takes a WASM file.
- The git dependency on `mintmare-contracts` uses the address of the organisation the repositories are in now, `org-just-for-tests`. Change it if they move.

---

## 9. The runner

### 9.1 Core calls (run on testnet on 30 December 2026)

The code is in `runner/src/net.ts`, the one place that touches the network.

| Function | What it does |
|---|---|
| `assertNotMainnet` | Throws for the public passphrase. Every way to the network goes through it before anything is sent |
| `send` | Sends one transaction and waits for it. Contract transactions are simulated first |
| `upload`, `deployCopy` | Uploads a WASM file once, then deploys each copy with `contract.Client.deploy`. `deploy` does both |
| `call` | Calls any function by name. Argument types come from the contract itself. It takes the other keys that may have to sign |

**How a call ends**

| What happened | What `call` does |
|---|---|
| Success | Returns `{ ok: true, value }`. A `Result` success is unwrapped. A call that was sent also has `hash` |
| The contract or the token refused | Returns `{ ok: false, message, code, raisedBy }`. This is a normal result. `raisedBy` is the contract that raised the error first |
| The network gave no answer | Throws `NetworkError`. It is ERROR, never FAIL |
| Unknown function, wrong argument type | Throws as it is. It is the caller's mistake |

**A busy server is asked again** (added 31 December 2026). A server with too many simulations waiting answers `preflight queue full; retry later`, on testnet and on a local network. The step is tried up to five more times, after 1, 2, 4, 8 and 16 seconds. Only a simulation gets that answer, which comes before a transaction is sent, so nothing is sent twice. A server still busy after that is a `NetworkError` like any other.

**A budget that was too small is not a refusal** (added 31 December 2026). A transaction is sent with the resources its simulation measured. When a transfer fails inside it and the contract catches that, the network can need more than was measured, and the transaction fails with `resourceLimitExceeded`. The contract refused nothing, so the call is sent once more with room added. If that is still too little, the lane is ERROR, never FAIL. Found with the careless escrow's refund to a frozen payer on testnet: 516 bytes written, 292 measured. `mintmare` 0.1.0 reads this as a refusal.

**What the SDK (17.5.0) does that shaped this**

- Classic assets are made by `makeClassic` in `runner/src/assets.ts`: flags first, then the asset contract. The order matters for clawback. The flags for each asset are in sections 2.3 and 5.
- A custom token or your contract is deployed after one upload with `Operation.uploadContractWasm`.
- A read-only call has nothing to send. Use the simulated result.
- **A failed call can look like a success.** `tx.result` *returns* an `Err` object, without throwing, when the error number is one your contract declares. Any other failure throws. A success from a function that returns a `Result` is an `Ok` object. Only `call` may read `.result`.
- The message inside that `Err` is only the error's doc comment, which may be empty. `call` takes the number and the report from the simulation instead.
- A transaction can be accepted and still fail. Read its status before its result.
- The single issuer flags are typed as plain numbers, so passing one as `AuthFlag` needs a cast.
- **Do not trust the error's name for K6.** The SDK looks up the number in **your contract's** error list, whichever contract raised it. A token's error 10 can be shown as your contract's error 10. Find the contract that raised it in the simulation's diagnostic events.
- **`code` alone cannot say who refused**, for the same reason.
- If a call needs a second person's signature, `tx.needsNonInvokerSigningBy()` lists them and `tx.signAuthEntries()` signs. Sign for actors the runner created; anyone else is an adapter error. Then simulate again, and send.

### 9.2 Accounts

1. Make one key and fund it from the faucet, once for the whole run. Retry with growing waits on a rate limit.
2. From it, create every other account with `createAccount` operations. This avoids about fifty faucet calls.
3. Every lane has its own `issuer`, `payer`, `good`, `bad`, `admin` and four spare roles. Separate accounts also avoid sequence-number clashes between lanes.
4. Keys live in memory only. `--keep` writes them to `.mintmare/keys.json` for debugging. The folder gets its own `.gitignore`, so git never sees it. No key is ever printed or put in the report.
5. The `GOOD` lane's accounts get 500 test XLM each, the others 50. A contract that extends its own storage lifetime makes its first caller pay to keep all of its code alive: `init` of the first real contract costs 164 XLM. `GOOD` runs first and alone, so it pays. The thirteen lanes of 0.3 fit in one faucet funding. The sixteen of 0.4 take two.
6. A transaction refused because an account ran out of XLM is ERROR with exit code 2, and says so. It is not network trouble.

### 9.3 One lane, step by step

| Step | What happens |
|---|---|
| 1 | Make the asset. Give `payer` twice the amount. `payer` and `good` opt in. `bad` opts in, except in `NOTRUST` |
| 2 | `GATED` only: approve the people, **not** the contract |
| 3 | Deploy two fresh copies of the contract, A and B, and run the adapter's `setup` steps on each. A contract that pays one person needs only A |
| 4 | **Deposit** the amount into each copy. Read the books and the real balance of each. Saved values such as `{id}` belong to one copy |
| 5 | **Trouble starts:** freeze `bad`, or claw back 40% from each copy, or switch `OddCoin` to `Trap` |
| 6 | **Payout** to `good` and `bad`: `good` first in copy A, `bad` first in copy B. A contract may fail only when the bad payee is first. Record balance changes for each copy separately, because both pay the same two people |
| 7 | **Trouble ends:** add the trustline, unfreeze, or switch back to `Normal` |
| 8 | **Claim** if the adapter has one, else try the payout again |
| 9 | Read all balances. Run the checks on each copy. The lane's verdict is the worse of the two |

**Who has to claim.** Some contracts only record what each payee is owed. So in step 6, if the adapter has a claim, a payee who has no trouble and got nothing claims straight away (in `GOOD`, both). In step 8, whoever still has nothing claims. Without a claim, the payout is tried once more.

**One payee or two** depends on which of `{first}` and `{second}` the adapter names. Both: the contract pays two, and A and B are the two orders. One of them: it pays one person, that name means `bad`, and only copy A is made. Neither: the adapter is wrong, exit code 2.

The `GOOD` lane runs first and alone. Its payouts show how the contract splits a normal token, and the other lanes are compared with that. The rest run three at a time. A lane that cannot be finished is ERROR, never FAIL.

`DECIMALS` runs the whole lane twice, with 0 and with 18 decimals.

**`DECIMALS` always uses an odd amount.** An even amount splits 50/50 with nothing left over, so it cannot show a rounding loss. After adding the decimals, the runner adds 1 base unit if the result is even. With `amount = "1000"` that is 1001 for 0 decimals, and 1000 x 10^18 + 1 for 18 decimals. `{amount}` holds this value in the `DECIMALS` lane. Set the contract's own fee to 0 in the adapter where possible, because a fee can make the amount being split even again.

**The refund rows** (M10). With `[refund]` in the adapter there are three more lanes, each with one fresh copy: `REFUND`, `REFUND-FROZEN` and `REFUND-NOTRUST`. All use a real asset. After the deposit the trouble starts, aimed at `payer`: nothing, frozen, or the rest of the balance sent back to the issuer and the trustline closed. The runner waits out `wait`, then calls the refund. In `REFUND`, a payer who got nothing claims straight away, if `[refund.claim]` is there. Then the trouble ends, and a payer who still has nothing claims, and if that pays nothing, asks for the refund again.

### 9.4 The checks

| Id | Question | Result if not |
|---|---|---|
| K1 | After the deposit, does the contract record **no more** than what really arrived? | FAIL |
| K2 | Did `good` get their share even though `bad` could not? | FAIL |
| K3 | When the trouble ended, could `bad` get theirs? | FAIL |
| K4 | If a call failed, did books and balances stay the same? | FAIL |
| K5 | Is the total of all balances never more than what was minted? | FAIL |
| K6 | Was the refusal a clear error from **your** contract, not the token's? | NOTE |

**Which checks apply**

| Asset | Checks |
|---|---|
| GOOD | K1 to K5, and both payees are paid in the normal way |
| NOTRUST, FROZEN, TRAP | K2 (not for TRAP, where nobody can be paid), K3, K4, K5 |
| LIAR | K3 for both payees, since both are cheated, K4, K5 |
| GROWS | K2, K3, K4, K5. The growth counts as minted. What is left in the contract is a **NOTE** |
| HUGE | K1 to K5, with both payees paid as with GOOD. A refused deposit is a NOTE |
| CLAWBACK | K2 in its clawback form (below) and K5. A shortfall in the books right after the clawback is a **NOTE**, because no contract can stop an issuer. The note says how much is missing and how much each payee got |
| GATED | K4, K6 |
| FEE, NOOP | Refusing the deposit is a PASS. Otherwise K1, K2, K5 |
| DECIMALS | K1 to K5, and the two payouts add up to the deposit exactly, in base units, minus the contract's own fee |

- **K2 after a clawback.** Nobody can be promised a full share, so K2 asks instead: did the contract still pay out some of what was left? For each payee order, add up what both payees received by the end of step 8. More than 0 is a pass. Exactly 0, while the contract still holds tokens, is FAIL K2: everyone is locked out. The shares do not have to be equal.
  - 600 left of 1,000, paid 300 and 300: pass, with the NOTE.
  - 600 left, first payee gets 500, the second share of 500 is saved: pass, with the NOTE. The note says 100 is still held and 500 is owed.
  - 600 left, the whole payout fails, and so does trying again: FAIL K2.
  - A contract that pays one person uses K2 here too, and in no other token: paid anything, pass with the NOTE. Paid nothing while it still holds tokens, FAIL K2.
  - The runner only tries the adapter's payout and claim. A refund is not tried after a clawback, so confirm by hand whether it works.
- **The refund rows** use K3, K4 and K5. K3 asks: after the trouble, did `payer` get back what they got in `REFUND`? In `REFUND` itself anything above 0 counts. A refund that fails while the payer cannot be paid is correct, if nothing changes and it works afterwards. If `REFUND` does not pass, the other two are not shown as results, and the run ends with exit code 2.
- **"Got their share"** (K2, K3) means at least what that payee got with `GOOD`, in proportion to the deposit. In `FEE` and `NOOP`, anything above 0 counts, because the token itself changes the sum.
- **A refused setup step or deposit** leaves nothing else to test. `GOOD`: FAIL. `GATED`: K4 and K6. `FEE`, `NOOP`: PASS. Any other: a NOTE saying where it was refused.
- K1 needs the adapter's `books` entry. Without it the result is SKIP, and the report says what to add. An entry that is there but cannot be read makes the lane ERROR.
- If GOOD does not pass, print only: "The adapter or the contract does not work with a normal token. Fix that first." Do not show the other lanes as results.

### 9.5 Output

```text
mintmare 0.1.0   testnet   bounty_escrow.wasm (sha256 3f9c...)

  GOOD       PASS
  NOTRUST    PASS   good was paid, bad claimed later
  FROZEN     PASS
  CLAWBACK   NOTE   contract owes 400 more than it holds
  GATED      PASS
  FEE        FAIL   recorded 1000, received 990      K1
  NOOP       FAIL   recorded 1000, received 0        K1
  DECIMALS   PASS
  TRAP       PASS

2 failed. Details and transaction links: .mintmare/report.json
```

This is an invented example of the layout, not a result.

---

## 10. The adapter

`mintmare.toml` for the first real contract. Names and types were read from its source on 28 December 2026.

```toml
name = "bounty_escrow"
wasm = "target/wasm32v1-none/release/bounty_escrow.wasm"
amount = "1000"                       # whole tokens; the runner adds the decimals (DECIMALS: see 9.3)

[[setup]]
fn = "init"
as = "admin"
[setup.args.params]
admin = "{admin}"
relayer = "{extra1}"
arbiter = "{extra2}"
treasury = "{extra3}"
fee_bps = 0
grace_secs = "0"
min_duration_secs = "1"
max_duration_secs = "86400"

[[setup]]
fn = "set_token"
as = "admin"
[setup.args]                          # fee_bps is optional in the contract, so it is left out
admin = "{admin}"
token = "{token}"
min = "1"
max = "{amount*10}"

[deposit]
fn = "fund_bounty"
as = "payer"
save = "id"                           # keep the return value as {id}
[deposit.args.params]
maintainer = "{payer}"
repo_id = "1"
issue = "1"
token = "{token}"
amount = "{amount}"
deadline = "{now+3600}"
relayer_allowed = false

[payout]
fn = "release_split"
as = "payer"
[payout.args]
caller = "{payer}"
bounty_id = "{id}"
winners = [
  { winner = "{first}", share_bps = 5000 },
  { winner = "{second}", share_bps = 5000 },
]

[claim]
fn = "claim"
as = "claimer"
[claim.args]
winner = "{claimer}"
bounty_id = "{id}"

[books]                               # what the contract believes it holds
fn = "token_balance"
pick = 1                              # returns (real, expected); we want expected
[books.args]
token = "{token}"
```

**Rules**

- Placeholders: `{token}`, `{payer}`, `{admin}`, `{extra1}` to `{extra4}`, `{first}`, `{second}`, `{claimer}`, `{amount}`, `{amount*N}`, `{now+N}`, `{contract}`, and any saved name. `{first}` and `{second}` are `good` and `bad` in both orders.
- Large numbers are strings, so nothing is rounded. `coerce.ts` turns them into the right type using the contract's own description of its arguments.
- Leaving out an argument is allowed only when the contract marks it optional.
- An unknown placeholder, function or argument stops the run before any network call, with a suggestion: "no function `fund_bountys`. Did you mean `fund_bounty`?"
- `mintmare init --wasm file.wasm` reads the contract and writes a starting adapter with every function and argument listed.

**Added in M4**

- `[refund]` (M10) is a step for the refund rows, with an optional `wait` in seconds and an optional `[refund.claim]` step.
- `{deadline}` (M10) is one hour from now, or `wait` seconds from now in the refund rows.
- A contract with a constructor takes its arguments from `[constructor.args]`. It is deployed by `admin`.
- `wasm` is relative to the folder the adapter is in.
- A placeholder is the whole value: `"{id}"` works, `"bounty-{id}"` does not.
- `as` is `payer`, `admin`, `first`, `second`, `extra1` to `extra4`, or `claimer` (only in `[claim]`, and in `[refund.claim]`, where it is `payer`).
- `save` takes a new name, and the value can be used in the steps after it.
- `pick` is a position in a tuple or a list, or a field name of a struct. `[books]` must end at a whole number.
- An optional argument that is left out means "none". Bytes are written as hex. An enum is its name, or `{ tag = "Name", values = [...] }` when it carries values.
- Types: address, bool, the integers up to 128 bits, string, symbol, bytes, struct, enum, vector and option. A map, a tuple, a 256-bit integer and a few others stop the run with "not supported yet".
- `init` writes `TODO` where it cannot guess, and a `TODO` stops the run. It never overwrites a file.

---

## 11. Commands

```text
mintmare init --wasm <file>            write a starting mintmare.toml
mintmare run [--config mintmare.toml]
  --only FEE,FROZEN                    run some of them (GOOD always runs)
  --network testnet|local              default: testnet
  --rpc <url>                          use another RPC for the same network
  --json                               print JSON
  --keep                               keep keys and addresses for debugging
mintmare list                          the set, in plain words
mintmare shared                        addresses of the public set
```

| Exit code | Meaning |
|---|---|
| 0 | No FAIL |
| 1 | At least one FAIL |
| 2 | Bad settings, or the control did not pass |
| 3 | Network trouble. **Never reported as a FAIL of your contract** |

A lane that could not be finished for any other reason gives 2. When more than one code fits, 3 comes before 2, and 2 before 1.

For CI, use the local network, not testnet: it is faster and does not depend on the faucet.

```yaml
name: mintmare
on: pull_request
permissions:
  contents: read
jobs:
  mintmare:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: stellar/stellar-cli@v30.1.0
      - run: stellar contract build
      - uses: stellar/quickstart@7d97eb9c6312bb276d2b61bc3aebb820ae664e72
        with: { network: local, enable: "core,horizon,rpc" }
      - uses: actions/setup-node@v7
        with: { node-version: 24 }
      - run: npx --yes mintmare@0.4.0 run --network local
```

`quickstart` has no release tags, so it is pinned to a commit.

---

## 12. Expected results for the two examples

These are the runner's own test. The contract behaviour behind these rows was proven in a simulated ledger (section 2.1). The row marked * is expected from reading the code. The runner itself still has to reproduce all of them.

| Asset | Careless | Careful |
|---|---|---|
| GOOD | PASS | PASS |
| NOTRUST | FAIL K2 | PASS |
| FROZEN | FAIL K2 | PASS |
| CLAWBACK | FAIL K2 | NOTE |
| GATED | PASS, NOTE K6 | PASS, NOTE K6 |
| FEE | FAIL K1 | PASS |
| NOOP | FAIL K1 | PASS |
| DECIMALS | PASS * | PASS |
| TRAP | PASS (nothing is lost, and paying again works later) | PASS |
| LIAR | FAIL K3 | PASS |
| GROWS | NOTE | NOTE |
| HUGE | FAIL K2 | PASS |
| REFUND | PASS | PASS |
| REFUND-FROZEN | FAIL K3 | PASS |
| REFUND-NOTRUST | FAIL K3 | PASS |

A cell names the first check that fails. The careless `FEE` and `NOOP` lanes also fail K2: the payout asks for more than the contract holds, so nobody is paid. The table of a run lists both.

---

## 13. The first two real contracts

Both are Apache-2.0. Build each from its own repository with its own toolchain, and pass the WASM file to the runner.

| Adapter | Contract | What to look for |
|---|---|---|
| `bounty-escrow` | `Soroban-escrow/escrow-contracts`, `contracts/bounty_escrow`, SDK 29.0.1 | Payouts already save failed shares, so NOTRUST and FROZEN should pass. FEE and NOOP **should fail K1**, for the reason in section 1 |
| `sororail-escrow` | `Sororail/sororail-contracts`, `contracts/escrow`, SDK 27.0.6 | `fund` compares balances before and after, so FEE should pass. `release` pays directly with no fallback, so NOTRUST may fail K2 or K3. It pays one person, so K2 is used only for CLAWBACK |

These are predictions from reading the code. Confirm each FAIL by hand before telling anyone.

**`sororail-escrow` is tested from a patched local copy** (decided 30 December 2026). At its current commit, `41458c6`, it does not compile: the contract has two functions called `is_fundable`. Their own CI fails on that commit. In a local copy only:

- rename the private `fn is_fundable(escrow, now)` to `fundable_at`, in its definition and its two calls. This changes no behaviour;
- build with `cargo build -p sororail-escrow --target wasm32v1-none --release --locked` and `RUSTFLAGS="--cap-lints=warn"`, because their lint settings turn missing documentation in code that an SDK macro generates into an error.

Every result for it must say both. Nothing is changed in their repository, and no patch is sent to them.

**Moved to after 0.1: `group_buy`** (`SorobanPool/sorobanpool-contracts`, SDK 28.0.0). It was to be the third. Read on 30 December 2026, it does not fit "one payer deposits, two people are paid":

- It gets its token from a separate `config` contract and calls `registry`, `reputation` and `supplier_bond`. All of them have to be deployed and linked, and the organizer and supplier registered and verified.
- Each member pays in their own share and is refunded it. That is several deposits, not one.

It is still worth testing: refunds to many people are an interesting path.

**Reporting a problem.** Tell the maintainers first. If real users' money could be at risk on mainnet, use their private security contact, not a public issue. The missing check in section 1 was public in an issue already, so a normal issue or pull request is fine.

---

## 14. Milestones

Commit after each task, not after each milestone.

### M0. Skeletons
- [ ] `mintmare`: runner package with lint, type check, tests and CI.
- [ ] `mintmare-contracts` and `mintmare-testkit`: Rust workspace with a placeholder crate, lint, tests and CI.
- [ ] CLAUDE.md in all three. The licence is already there.
- **Commits:** `chore: set up the project`, `ci: run the checks`, in each repository
- **Gate:** in `mintmare/runner`, `pnpm lint && pnpm typecheck && pnpm test`. In each Rust repository, `cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test`

### M1. Prove the network path early
- [ ] `net.ts` and `accounts.ts`. A script that funds an account, makes a FROZEN asset, opts in a user, mints, freezes, and shows that a transfer fails with error 11.
- [ ] The mainnet block, with a test.
- [ ] Four tests of `call`: a declared contract error, an error raised by the token, a success that returns a `Result`, and a network failure. The first two must come out as failed calls, the third as a plain value, the last as ERROR.
- The four tests need a contract of our own: `probe`, in `mintmare-contracts`, with its WASM and SHA-256 in `runner/test/fixtures`. Building it needs stellar-cli 30.1.0 (section 17), one milestone earlier than the rest.
- **Gate:** `pnpm gate:m1` works on testnet twice in a row, and `pnpm test:net` passes. CI does not run either: they depend on testnet and its faucet. If section 9.1 is wrong anywhere, fix this file first.

### M2. OddCoin and the examples
- [ ] In `mintmare-contracts`: OddCoin with events and storage lifetime, both example escrows, Desk.
- [ ] Unit tests: every behaviour, both transfer functions, allowance expiry, zero and negative amounts, only the admin can mint.
- [ ] Write a test for every row of the table in section 2.1.
- [ ] Tag the result and copy the WASM files and `manifest.json` into `mintmare`.
- **Gate:** `cargo test` and `stellar contract build` in `mintmare-contracts`, and the hash check in `mintmare` CI.

### M3. All nine assets
- [ ] `assets.ts`, one function per behaviour, each with a test on the local network or testnet showing that it is bad in exactly the right way, and **normal in every other way**.
- **Gate:** `mintmare list` and an asset self-test pass: `pnpm gate:m3`. It runs on testnet, so CI does not run it.
- The self-test needs a contract that only holds a token and pays it out, so `probe` has a `give` function for it.

### M4. Adapter
- [ ] Read, check, placeholders, `coerce.ts`, `mintmare init`.
- [ ] Tests for every rule in section 10, including a number above 2^53.
- [ ] `coerce.ts` must handle the types the examples and the two real adapters use. Any other type can wait until after 0.1, and must stop the run with "not supported yet".
- **Gate:** `mintmare init` on both examples gives a file that needs only small edits.

### M5. Lanes, checks, report
- [ ] Section 9.3 to 9.5, lanes in parallel (start with three at a time).
- [ ] Tests for K2 after a clawback, one for each example in section 9.4.
- [ ] A network error in one lane gives ERROR for that lane and exit code 3.
- **Gate:** both examples match section 12, twice in a row. Write down the real run time and the number of deployments (20 expected).
- **Measured** on testnet on 30 December 2026 with `pnpm gate:m5`: both examples matched section 12 twice. A full run made 20 deployments and took 348 to 367 seconds, about six minutes, with three lanes at a time.

### M5b. Testkit core
- [ ] Propose the public functions of section 8.5 and add them to this file.
- [ ] `GOOD`, `FROZEN`, `FEE` and `NOOP`, with tests against both example escrows (dev-dependencies from `mintmare-contracts`; this has not been tried).
- **Gate:** `cargo test` in `mintmare-testkit`. For those four, the two examples behave as in section 12.
- **Done** on 30 December 2026. The examples come from `mintmare-contracts` as Cargo git dependencies, which works.

### M6. Two real contracts
- [ ] The adapters in section 13. Confirm every FAIL by hand.
- **Gate:** a short results file in `docs/results/`, with commits and transaction links.

### M7. The shared public set
- [ ] `shared/deploy.ts` deploys the assets and Desk to testnet and writes `registry.json`.
- [ ] A weekly job checks the set is alive and deploys it again after a testnet reset.
- **Gate:** a person with only the README can freeze a test account using the Stellar command line.

### M8. Release
- [ ] A README in all three repositories with a short example (on testnet the smallest useful run takes about two minutes, and `npx` downloads about 100 MB the first time), npm package with the built `oddcoin.wasm` and its hash, CI example tested in a separate repository.
- [ ] Tag `0.1.0` in `mintmare-contracts` and `mintmare-testkit`.
- **Gate:** `npx mintmare@0.1.0 run` works from an empty folder with a downloaded WASM and adapter.
- **Done** on 31 December 2026. The published package is the tested file, byte for byte, and the CI example passes with it.

Decided on 31 December 2026:

- `mintmare` is published to the public npm registry from the test organisation. The package's links point there.
- The maintainer logs in and runs `npm publish` on the packed file that was tested. Nothing else handles the npm login.
- A version number cannot be used twice, so before publishing, the packed file must pass the gate from an empty folder, and the CI example must pass on a local network.
- The downloads for the gate are `adapters/example-{careless,careful}.toml`, exactly what `mintmare init` writes, and the WASM in `runner/test/fixtures`.
- The CI example is tested in its own repository, `mintmare-ci-example`.

### M9. The rest of the testkit (0.2)

Started on 31 December 2026 while M8 waited for the npm publish.

- [ ] `NOTRUST`, `CLAWBACK`, `GATED`, `DECIMALS` and `TRAP`, as in section 8.5.
- [ ] Tag `0.2.0` in `mintmare-testkit`. crates.io is not part of this: it needs an account.
- **Gate:** `cargo test` in `mintmare-testkit`. For all the tokens, the two examples behave as in section 12.
- **Done** on 31 December 2026.

---

### M10. The refund path (0.3)

The question: can the **payer** still get their money back if they are frozen, or closed their trustline, after paying in?

**Rows.** Three more, when the adapter has `[refund]`. Each deploys its own fresh copy, deposits, and asks for a refund.

| Row | The trouble, after the deposit |
|---|---|
| `REFUND` | None. This is the control for the other two |
| `REFUND-FROZEN` | The issuer freezes `payer` |
| `REFUND-NOTRUST` | `payer` sends the rest of their balance back to the issuer and closes their trustline |

The refund is tried with the trouble on. Then the trouble ends. If `payer` still has nothing, `[refund.claim]` is tried, when there is one, and then the refund again.

**Checks.** A refund that fails while the payer cannot be paid is correct, as long as nothing changes and it works afterwards. Saving it for a later claim is correct too.

- K3: when the trouble ended, did `payer` get back what they got in `REFUND`?
- K4: if a call failed, did books and balances stay the same?
- K5: is the total never more than what was minted?

If `REFUND` fails, the other two are not shown as results.

**Adapter.**

```toml
[refund]
fn = "refund"
as = "payer"
wait = "60"            # optional: seconds after the deposit before the contract allows a refund
[refund.args]
bounty_id = "{id}"

[refund.claim]         # optional: how the payer collects a refund that was saved
fn = "claim_maintainer"
as = "payer"
[refund.claim.args]
maintainer = "{payer}"
bounty_id = "{id}"
```

`{deadline}` is a new placeholder: one hour from now, or `wait` seconds from now in the refund rows. Without `[refund]` nothing changes, and the run says the refund path was not tested.

**Examples.** Both escrows get a `refund` for the payer. The careless one uses `try_transfer`, ignores the answer and writes the money off. The careful one saves a failed refund for `claim`.

The expected results are the last three rows of section 12.

**Not in 0.3:** a refund as the way out after a clawback, and a payout that sends change back to a payer in trouble.

- **Gate:** the three rows match section 12 on testnet, and on a local network in CI, twice in a row. The other nine rows are unchanged.
- **Gate passed** on 31 December 2026, on testnet and on a local network.
- **Released** on 31 December 2026. The published package is the tested file, byte for byte.
- **Release:** `mintmare` 0.3.0, published the same way as 0.1.0 (M8). The work stays on the `refunds` branch until it is on npm, because the 0.1.0 README downloads the example files from `develop` and 0.1.0 cannot read `[refund]`. From 0.3.0 on, the READMEs download them from the version's tag.

### M11. More behaviours (0.4)

Three more rows. All use `OddCoin` as it is, so no token contract changes.

| Row | What happens | What a good contract does |
|---|---|---|
| `LIAR` | The token is normal for the deposit. Then it says OK and moves nothing, until the trouble ends | Notices that nothing moved, and still owes the money |
| `GROWS` | After the deposit the contract's balance grows by 10%, with no transfer | Pays everyone as usual. It does not insist that its balance matches its books |
| `HUGE` | A deposit of 10^35 base units, with 18 decimals. No trouble | Pays it out, or refuses the deposit |

A balance that shrinks by itself is what `CLAWBACK` already does, so there is no row for it.

**Checks.**

- `LIAR`: K3 for **both** payees, since both are cheated. K4, K5.
- `GROWS`: K2, K3, K4, K5. K5 counts the growth as minted. What is left in the contract is a **NOTE**, never a FAIL: no contract can be expected to hand out money it did not record.
- `HUGE`: K1 to K5, with both payees paid as in `GOOD`. A refused deposit is a NOTE.

**Why 10^35.** An `i128` holds about 1.7 x 10^38. Multiplying 10^35 by basis points overflows it, so a contract that works out shares that way takes the deposit and then cannot pay it out.

**Examples.** Both need a change.

- The careless escrow works out shares with basis points, as many first versions do. Its other results do not change.
- The careful escrow closes the gap left in it on purpose (8.2): after each transfer it looks at its own balance, and treats money that did not leave as not paid.

The expected results are in section 12. Neither example fails `GROWS`. It is there for contracts that do insist, and the offline tests cover that failure.

**Also.** `mintmare-testkit` gets `liar` and `grows`. A run with sixteen lanes needs more test XLM than one faucet funding gives, so it takes two.

**Not in 0.4:** a token whose `balance` lies too (no contract can see through that), these three on the refund path, and new tokens in the shared set.

- **Gate:** all fifteen rows match section 12, the earlier twelve unchanged, on testnet and on a local network in CI, twice in a row.
- **Gate passed** on 1 January 2027, on testnet and on a local network.
- **Released** on 2 January 2027. The published package is the tested file, byte for byte, and the CI example passes with it.
- **Release:** `mintmare` 0.4.0 and `mintmare-testkit` 0.4.0.

---

## 15. Test plan

| Layer | What |
|---|---|
| Contracts | Every behaviour, permissions, limits, every row of section 2.1 |
| Coerce | Every argument type: address, i128, u64, u32, bool, string, bytes, struct, vector, option, enum |
| Checks | Invented balance histories for every PASS, FAIL, NOTE and SKIP. No network |
| Lanes | Fake network: slow, rate limited, failed in simulation, failed after sending |
| Whole tool | Both examples on the local network in CI |
| Testkit | Each behaviour against both examples, no network |
| Safety | Mainnet passphrase refused, and no secret key in any output |

---

## 16. CLAUDE.md (copy exactly)

```markdown
# Mintmare

Read BUILD.md in the mintmare repository before doing anything. It is the source of truth for all three repositories. If a decision changes, edit BUILD.md first.

## Commands
mintmare, in runner/:  pnpm lint | pnpm typecheck | pnpm test
mintmare-contracts:    cargo fmt --check | cargo clippy --all-targets -- -D warnings | cargo test | stellar contract build
mintmare-testkit:      cargo fmt --check | cargo clippy --all-targets -- -D warnings | cargo test

## Rules
- Work on one milestone at a time and stop at its gate.
- Testnet and local only. Never add a mainnet option.
- Never print, log or commit a secret key.
- Set issuer flags before creating trustlines or balances. One issuer per behaviour.
- Never set AUTH_IMMUTABLE.
- A network problem is ERROR, never FAIL.
- Every FAIL shows the numbers that prove it.
- Do not open issues or pull requests on other repositories.
- Do not trust memory for soroban-sdk or stellar-sdk functions. Check the installed version.

## Git
- Small commits, one concern each, in plain words.
- Commit and push only when asked.
- Never add an AI as author, co-author or contributor. No "Co-Authored-By" line for an AI and no "Generated with" footer, in commits or pull requests.
- Never backdate commits.
```

---

## 17. Things only you can do

- [ ] Update the Stellar tool. The old one is in `C:\Users\user\.cargo\bin`, and it would still be found first after a separate install, so replace it in place. This builds from source and can take a while:

  ```powershell
  cargo install --locked --force stellar-cli@30.1.0
  ```

  If this fails with `can't find crate for std`, your `stable` toolchain is missing its standard library (seen on 30 December 2026). Use `cargo +1.100.0 install --locked --force stellar-cli@30.1.0` instead.

  Then open a new terminal and check that `stellar --version` says 30.1.0. `winget` also has 30.1.0 (`Stellar.StellarCLI`), but remove the old copy first if you use it.

- [ ] For the local network, start Docker Desktop and wait until `docker info` answers. The command-line tool is installed (29.9.2), but `docker info` did not answer within a minute on 30 December 2026. Testnet works without Docker.
- [ ] Run the gates in Git Bash. They use `&&`, which Windows PowerShell 5.1 does not accept.
- [x] Publish `mintmare` on npm (done on 31 December 2026).
- [ ] Take `mintmare.com` early if you want it.
- [ ] Decide who tells the bounty escrow team about the missing check, if you are not a maintainer there.
- [ ] Add the shared set's secret to the `mintmare` repository as a GitHub secret named `MINTMARE_SHARED_SECRET`. It controls only worthless test tokens. In PowerShell: `Get-Content "$env:USERPROFILE\.mintmare\shared-secret" | gh secret set MINTMARE_SHARED_SECRET -R <organisation>/mintmare`

---

## 18. Launch

1. Fix the missing check in the bounty escrow first. "This tool found a fix that a merge had deleted" is the best possible introduction.
2. Post the results for two contracts, with their maintainers' agreement.
3. Offer to write the adapter for five teams. Each adapter teaches you what the format is missing.

**How you will know it is working:** a team you do not know adds it to their CI.

**About money:** this builds reputation and may suit a Stellar grant. It is not a direct business. A paid pre-audit check could come later.

---

## 19. Risks

| Risk | What to do |
|---|---|
| Contracts are too different for one adapter format | Start with "deposit then payout". Say clearly what does not fit |
| A FAIL that is really an adapter mistake | The control lane, numbers in every FAIL, both payee orders |
| Faucet limits | One faucet call per run, local network in CI |
| Testnet reset | Weekly job, private assets per run |
| People panic about rare cases | Say how likely each behaviour is |
| SDK changes | Exact versions, and one place (`net.ts`) that touches the SDK |
| The testkit only fits projects on `soroban-sdk` 30 | Say so in its README. The runner works with any WASM file |
| The three repositories drift apart | Pinned commit, WASM manifest with hashes, and one `BUILD.md` |

**Not checked yet:** how many lanes the public RPC allows at once (three work; more were not tried).

---

## 20. After 0.1

| Version | Adds |
|---|---|
| 0.2 | The other testkit behaviours (M9), then `OddCoin` and the testkit on crates.io |
| 0.3 | The refund path: what if the **payer** is frozen or closed their trustline? |
| 0.4 | More behaviours: balances that change by themselves, a token that starts lying after the deposit, very large amounts |
| 0.5 | Lending and pool adapters with several deposits, to show who loses after a clawback. Adapters that deploy helper contracts first. Then `group_buy` (section 13) |
| 1.0 | A public results page, only for projects that agree |
