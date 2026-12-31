// The rules of section 10, checked against real contract descriptions. No network.
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import {
  ACTORS,
  AdapterError,
  checkSettings,
  filler,
  loadAdapter,
  readSettings,
  specOf,
  type Values,
} from "../src/adapter.ts";
import { coerce } from "../src/coerce.ts";

const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
const careful = specOf(readFileSync(fixture("example-careful.wasm")));
const shapes = specOf(readFileSync(fixture("shapes.wasm")));

const HEAD = `name = "careful"
wasm = "careful.wasm"
amount = "1000"
`;
const DEPOSIT = `
[deposit]
fn = "deposit"
as = "payer"
args = { token = "{token}", from = "{payer}", amount = "{amount}" }
`;
const PAYOUT = `
[payout]
fn = "payout"
as = "payer"
args = { payees = ["{first}", "{second}"] }
`;
const CLAIM = `
[claim]
fn = "claim"
as = "claimer"
args = { payee = "{claimer}" }
`;
const BOOKS = `
[books]
fn = "held"
`;
const GOOD = HEAD + DEPOSIT + PAYOUT + CLAIM + BOOKS;

const problems = (text: string) => checkSettings(careful, readSettings(text));
const changed = (from: string, to: string) => {
  expect(GOOD).toContain(from);
  return problems(GOOD.replace(from, to));
};

describe("the adapter", () => {
  it("accepts a correct one", () => {
    expect(problems(GOOD)).toEqual([]);
  });

  it("suggests the function that was meant", () => {
    expect(changed('fn = "deposit"', 'fn = "deposti"')).toEqual([
      "deposit.fn: no function `deposti`. Did you mean `deposit`?",
    ]);
  });

  it("suggests the argument that was meant", () => {
    expect(changed('from = "{payer}"', 'form = "{payer}"')).toEqual([
      "deposit: `deposit` has no argument `form`. Did you mean `from`?",
      "deposit.args.from is missing. It expects address.",
    ]);
  });

  it("suggests the placeholder that was meant", () => {
    expect(changed('"{token}"', '"{tokn}"')).toEqual([
      "deposit.args.token: unknown placeholder {tokn}. Did you mean `token`?",
    ]);
  });

  it("suggests the setting that was meant", () => {
    expect(() => readSettings(`${GOOD}[payuot]\n`)).toThrow("`payuot` Did you mean `payout`?");
    expect(() => readSettings(HEAD + DEPOSIT)).toThrow("payout is missing");
    expect(() => readSettings(GOOD.replace('"1000"', "1000"))).toThrow("amount");
    expect(() => readSettings(GOOD.replace('as = "payer"', 'as = "boss"'))).toThrow("deposit.as");
  });

  it.each([
    ["a number for an address", '"{token}"', '"{amount}"', "is a number, not a address"],
    ["an address for a number", '"{amount}" }', '"{payer}" }', "is an address, not a i128"],
    ["half a value", '"{amount}" }', '"{amount}0" }', "must be the whole value"],
    ["a TODO", '"{amount}" }', '"TODO" }', "is still TODO"],
    ["claimer before the claim", '"{first}"', '"{claimer}"', "It does not exist yet here"],
    [
      "claimer as a step",
      'as = "payer"',
      'as = "claimer"',
      "only exists in [claim] and [refund.claim]",
    ],
    [
      "books that are no number",
      'fn = "held"',
      'fn = "claim"\nargs = { payee = "{payer}" }\npick = 0',
      "books.pick",
    ],
  ])("refuses %s", (_what, from, to, message) => {
    expect(changed(from, to).join("\n")).toContain(message);
  });

  it("reports everything that is wrong at once", () => {
    const wrong = GOOD.replace('fn = "deposit"', 'fn = "nope"').replace('"{first}"', '"{nope}"');
    expect(problems(wrong)).toHaveLength(2);
  });

  it("saves a value for later steps, with its type", () => {
    const save = (name: string) => GOOD.replace('as = "payer"', `as = "payer"\nsave = "${name}"`);
    expect(problems(save("id"))).toEqual([]);
    expect(problems(save("token"))).toContain("deposit.save: `token` is already taken.");
    // `deposit` returns an i128, which is not an address.
    expect(problems(save("id").replace('"{first}"', '"{id}"')).join()).toContain(
      "{id} is a i128 and this expects address",
    );
    // Before the step that saves it, the name means nothing.
    expect(problems(save("id").replace('"{amount}" }', '"{id}" }')).join()).toContain(
      "unknown placeholder {id}",
    );
  });

  it("asks for constructor arguments only where there is a constructor", () => {
    expect(problems(`${GOOD}[constructor.args]\nowner = "{admin}"\n`)).toEqual([
      "constructor: this contract has no constructor.",
    ]);
    const made = `${HEAD}
[deposit]
fn = "pair"
as = "payer"
args = { amount = "{amount*10}", at = "{now+60}" }
[payout]
fn = "summary"
as = "admin"
[books]
fn = "summary"
pick = "held"
`;
    const check = (text: string) => checkSettings(shapes, readSettings(text));
    expect(check(made)).toEqual(["constructor.args.owner is missing. It expects address."]);
    expect(check(`${made}[constructor.args]\nowner = "{admin}"\n`)).toEqual([]);
    const books = check(`${made.replace('pick = "held"', 'pick = "owner"')}`).join();
    expect(books).toContain("`summary` gives address, not a whole number");
  });

  it("picks one value of a tuple for the books", () => {
    const tuple = `${HEAD}
[constructor.args]
owner = "{admin}"
[deposit]
fn = "pair"
as = "payer"
args = { amount = 1 }
[payout]
fn = "summary"
as = "admin"
[books]
fn = "pair"
args = { amount = 1 }
`;
    const check = (text: string) => checkSettings(shapes, readSettings(text)).join();
    expect(check(tuple)).toContain("gives (i128, option<u64>), not a whole number");
    expect(check(`${tuple}pick = 0\n`)).toBe("");
    expect(check(`${tuple}pick = 2\n`)).toContain("there is no `2`");
  });

  it("gives every placeholder its value", () => {
    const actors = Object.fromEntries(
      ACTORS.map((actor) => [actor, Keypair.random().publicKey()]),
    ) as Values["actors"];
    const made = StrKey.encodeContract(Buffer.alloc(32, 1));
    const i128 = careful.getFunc("deposit").inputs[2]?.type;
    const address = careful.getFunc("deposit").inputs[0]?.type;
    if (!i128 || !address) throw new Error("deposit has changed");
    const saved = new Map([["id", { type: i128, value: 42n }]]);
    const values = {
      token: made,
      contract: made,
      actors,
      amount: 10n ** 19n,
      now: 1000n,
      deadline: 1060n,
      saved,
    };
    const fill = filler(careful, values);
    const of = (name: string, type: typeof i128) => coerce(careful, type, `{${name}}`, "x", fill);

    for (const actor of ACTORS) expect(of(actor, address)).toBe(actors[actor]);
    expect(of("token", address)).toBe(made);
    expect(of("contract", address)).toBe(made);
    expect(of("amount", i128)).toBe(10n ** 19n);
    expect(of("amount*10", i128)).toBe(10n ** 20n);
    expect(of("now+3600", i128)).toBe(4600n);
    expect(of("deadline", i128)).toBe(1060n);
    expect(() => of("deadline", address)).toThrow("is a number");
    expect(of("id", i128)).toBe(42n);
    expect(() => of("amount+1", i128)).toThrow("unknown placeholder");
    expect(() => of("extra5", address)).toThrow("unknown placeholder");
  });

  it("reads the example in BUILD.md", () => {
    const build = readFileSync(new URL("../../BUILD.md", import.meta.url), "utf8");
    const example = /## 10\. The adapter[\s\S]*?```toml\r?\n([\s\S]*?)```/.exec(build)?.[1];
    const settings = readSettings(example ?? "");
    expect(settings.setup.map((one) => one.fn)).toEqual(["init", "set_token"]);
    expect(settings.books).toMatchObject({ fn: "token_balance", pick: 1n });
  });

  it("finds the WASM next to the adapter, and names what is missing", () => {
    const folder = mkdtempSync(join(tmpdir(), "mintmare-"));
    const file = join(folder, "mintmare.toml");
    writeFileSync(file, GOOD);
    expect(() => loadAdapter(file)).toThrow("cannot read the WASM file");
    writeFileSync(join(folder, "careful.wasm"), "not wasm");
    expect(() => loadAdapter(file)).toThrow("not a contract WASM file");
    writeFileSync(join(folder, "careful.wasm"), readFileSync(fixture("example-careful.wasm")));
    expect(loadAdapter(file).name).toBe("careful");
    expect(() => loadAdapter(join(folder, "none.toml"))).toThrow(AdapterError);
  });
});
