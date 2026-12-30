// Every argument type, converted against a real contract's description of itself (shapes).
import { readFileSync } from "node:fs";
import { Keypair, scValToNative } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { specOf } from "../src/adapter.ts";
import { coerce, type Fill, SettingError } from "../src/coerce.ts";

const spec = specOf(readFileSync(new URL("./fixtures/shapes.wasm", import.meta.url)));
const who = Keypair.random().publicKey();
const noPlaceholders: Fill = (name) => {
  throw new Error(`no placeholder expected: ${name}`);
};

const input = (fn: string, name: string) => {
  const found = spec.getFunc(fn).inputs.find((one) => one.name.toString() === name);
  if (!found) throw new Error(`no argument ${name}`);
  return found.type;
};
const all = (value: unknown) =>
  coerce(spec, input("echo", "all"), value, "all", noPlaceholders) as Record<string, unknown>;

// Written the way the TOML parser gives it: whole numbers as bigint, large ones as text.
const everything = {
  who,
  big: "170141183460469231731687303715884105727",
  huge: "340282366920938463463374607431768211455",
  time: "9007199254740993",
  offset: -5n,
  count: 7n,
  change: -3n,
  yes: true,
  text: "hello",
  word: "a_word",
  hash: "ab".repeat(32),
  data: "0x0102",
  shares: [{ winner: who, share_bps: 5000n }],
  colour: { tag: "Mix", values: [1n, 2n] },
  level: "High",
};

const refused = (change: Record<string, unknown>) => () => all({ ...everything, ...change });

describe("coerce", () => {
  it("converts every type, and the SDK accepts the result", () => {
    const converted = all(everything);
    expect(converted).toMatchObject({
      big: 2n ** 127n - 1n,
      huge: 2n ** 128n - 1n,
      offset: -5n,
      count: 7,
      change: -3,
      maybe: null,
      colour: { tag: "Mix", values: [1, 2] },
      level: 2,
    });
    const [sent] = spec.funcArgsToScVals("echo", { all: converted });
    expect(sent && scValToNative(sent)).toMatchObject({ who, count: 7, text: "hello" });
  });

  it("keeps a number above 2^53 exact", () => {
    expect(all(everything).time).toBe(9007199254740993n);
    expect(all({ ...everything, time: 9007199254740993n }).time).toBe(9007199254740993n);
    // As a plain JavaScript number it has already been rounded, so it is refused.
    expect(refused({ time: 2 ** 53 + 2 })).toThrow(SettingError);
  });

  it("takes an option that is given or left out", () => {
    expect(all({ ...everything, maybe: who }).maybe).toBe(who);
    expect(all(everything).maybe).toBeNull();
  });

  it("takes an enum by name or by number", () => {
    expect(all({ ...everything, colour: "Red" }).colour).toEqual({ tag: "Red" });
    expect(all({ ...everything, level: 1n }).level).toBe(1);
  });

  it.each([
    ["a number that does not fit", { count: 2n ** 32n }, "does not fit in u32"],
    ["a fraction", { count: 1.5 }, "expected u32"],
    ["a word for a number", { big: "lots" }, 'all.big: expected i128, got "lots"'],
    ["a bad address", { who: "GABC" }, "expected address"],
    ["text for a bool", { yes: "true" }, "expected bool"],
    ["a space in a symbol", { word: "a word" }, "expected symbol"],
    ["a short hash", { hash: "ab" }, "expected 32 bytes, got 1"],
    ["bytes that are not hex", { data: "xyz" }, "expected bytes"],
    ["one thing for a list", { shares: who }, "expected vector<Share>"],
    ["a misspelt field", { colour: "Red", yess: true }, "no field `yess`. Did you mean `yes`?"],
    ["a missing field", { who: undefined }, "all.who is missing"],
    ["an unknown case", { colour: "Rde" }, "no case `Rde`. Did you mean `Red`?"],
    ["a case without its values", { colour: "Mix" }, "needs values = [u32, u32]"],
    ["values for a plain case", { colour: { tag: "Red", values: [] } }, "takes no values"],
    ["an unknown level", { level: 3n }, "expected Level"],
  ])("refuses %s", (_what, change, message) => {
    expect(refused(change)).toThrow(message);
  });

  it("says so for a type it cannot do yet", () => {
    const map = () => coerce(spec, input("tally", "votes"), {}, "votes", noPlaceholders);
    expect(map).toThrow("the type map<symbol, u32> is not supported yet");
  });
});
