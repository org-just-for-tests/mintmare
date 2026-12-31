// Reads and checks the adapter (section 10). Everything here happens before any network call.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { contract, StrKey, type xdr } from "@stellar/stellar-sdk";
import { parse } from "smol-toml";
import { z } from "zod";
import { coerce, type Fill, isInteger, SettingError, suggest, typeName } from "./coerce.ts";

export const ACTORS = [
  "payer",
  "admin",
  "first",
  "second",
  "claimer",
  "extra1",
  "extra2",
  "extra3",
  "extra4",
] as const;
export type Actor = (typeof ACTORS)[number];

/** Names a saved value cannot take, because they already mean something. */
const BUILT_IN = [...ACTORS, "token", "contract", "amount", "now", "deadline"];

const table = z.record(z.string(), z.unknown()).default({});
const step = z.strictObject({
  fn: z.string(),
  as: z.enum(ACTORS),
  args: table,
  save: z
    .string()
    .regex(/^[a-z]\w*$/i, "a name made of letters, digits and _")
    .optional(),
});
const unsaved = step.omit({ save: true });
const refund = unsaved.extend({
  wait: z.string().regex(/^\d+$/, 'seconds in quotes, such as "60"').optional(),
  claim: unsaved.optional(),
});
const books = z.strictObject({
  fn: z.string(),
  args: table,
  pick: z.union([z.bigint().nonnegative(), z.string()]).optional(),
});
const file = z.strictObject({
  name: z.string().min(1),
  wasm: z.string().min(1),
  amount: z.string().regex(/^[1-9]\d*$/, 'whole tokens in quotes, such as "1000"'),
  setup: z.array(step).default([]),
  deposit: step,
  payout: step,
  claim: step.optional(),
  refund: refund.optional(),
  books: books.optional(),
});
// Checked apart from the rest: every JavaScript object already has a `constructor`.
const constructorTable = z.strictObject({ args: table });

export type Step = z.infer<typeof step>;
export type Books = z.infer<typeof books>;
export type Settings = z.infer<typeof file> & { constructorArgs: Record<string, unknown> };

export interface Adapter extends Settings {
  bytes: Uint8Array;
  spec: contract.Spec;
}

/** Everything wrong with an adapter, so it can be fixed in one go. */
export class AdapterError extends Error {
  override name = "AdapterError";
  readonly problems: string[];

  constructor(problems: string[]) {
    super(problems.join("\n"));
    this.problems = problems;
  }
}

/** The settings a table may hold, to suggest the right name for a wrong one. */
function settingsAt(path: PropertyKey[]): string[] {
  if (path.length === 0) return [...Object.keys(file.shape), "constructor"];
  if (path[0] === "books") return Object.keys(books.shape);
  if (path[0] !== "refund") return Object.keys(step.shape);
  return Object.keys(path.length === 1 ? refund.shape : unsaved.shape);
}

function shapeProblems(error: z.ZodError, prefix: string): string[] {
  return error.issues.map((issue) => {
    const where = [prefix, ...issue.path.map(String)].filter(Boolean).join(".");
    if (issue.code === "unrecognized_keys") {
      const keys = issue.keys.map((key) => `\`${key}\`${suggest(key, settingsAt(issue.path))}`);
      return `${where || "the adapter"}: unknown setting ${keys.join(", ")}`;
    }
    if (issue.message.endsWith("received undefined")) return `${where} is missing.`;
    return `${where}: ${issue.message}`;
  });
}

/** The TOML as settings, checked for shape only. */
export function readSettings(text: string): Settings {
  let parsed: Record<string, unknown>;
  try {
    // Whole numbers become bigint, so nothing is rounded.
    parsed = parse(text, { integersAsBigInt: true });
  } catch (error) {
    throw new AdapterError([error instanceof Error ? error.message : String(error)]);
  }
  const hasConstructor = Object.hasOwn(parsed, "constructor");
  const { constructor: made, ...rest } = parsed;
  const main = file.safeParse(rest);
  const extra = constructorTable.safeParse(hasConstructor ? made : {});
  if (!main.success || !extra.success) {
    throw new AdapterError([
      ...(main.success ? [] : shapeProblems(main.error, "")),
      ...(extra.success ? [] : shapeProblems(extra.error, "constructor")),
    ]);
  }
  return { ...main.data, constructorArgs: extra.data.args };
}

export interface Values {
  token: string;
  contract: string;
  actors: Record<Actor, string>;
  /** The deposit in base units. */
  amount: bigint;
  /** Seconds since 1970. */
  now: bigint;
  /** An hour from now, or sooner in a refund row. */
  deadline: bigint;
  /** What earlier steps returned, by the name they saved it under. */
  saved: ReadonlyMap<string, { type: xdr.ScSpecTypeDef; value: unknown }>;
}

/** Gives placeholders their values. `missing` names those that do not exist at this point. */
export function filler(spec: contract.Spec, values: Values, missing: string[] = []): Fill {
  const fill: Fill = (name, type, where) => {
    const saved = values.saved.get(name);
    if (saved) {
      if (typeName(saved.type) !== typeName(type)) {
        const kinds = `is a ${typeName(saved.type)} and this expects ${typeName(type)}`;
        throw new SettingError(`${where}: {${name}} ${kinds}.`);
      }
      return saved.value;
    }
    const sum = /^(amount|now)(?:([*+])(\d+))?$/.exec(name);
    if (sum && (sum[2] === undefined || sum[2] === (sum[1] === "amount" ? "*" : "+"))) {
      if (!isInteger(type)) {
        throw new SettingError(`${where}: {${name}} is a number, not a ${typeName(type)}.`);
      }
      const by = BigInt(sum[3] ?? (sum[1] === "amount" ? 1 : 0));
      const number = sum[1] === "amount" ? values.amount * by : values.now + by;
      return coerce(spec, type, number, where, fill);
    }
    const addresses: Record<string, string> = {
      ...values.actors,
      token: values.token,
      contract: values.contract,
    };
    if (name === "deadline") {
      if (!isInteger(type)) {
        throw new SettingError(`${where}: {${name}} is a number, not a ${typeName(type)}.`);
      }
      return coerce(spec, type, values.deadline, where, fill);
    }
    const address = Object.hasOwn(addresses, name) ? addresses[name] : undefined;
    if (address !== undefined && !missing.includes(name)) {
      if (type.type !== "scSpecTypeAddress") {
        throw new SettingError(`${where}: {${name}} is an address, not a ${typeName(type)}.`);
      }
      return address;
    }
    const known = [...BUILT_IN, ...values.saved.keys()].filter((one) => !missing.includes(one));
    const hint = missing.includes(name) ? " It does not exist yet here." : suggest(name, known);
    throw new SettingError(`${where}: unknown placeholder {${name}}.${hint}`);
  };
  return fill;
}

/** A function's arguments with every setting and placeholder turned into its value. */
export function fillArgs(
  spec: contract.Spec,
  fn: string,
  args: Record<string, unknown>,
  fill: Fill,
): Record<string, unknown> {
  return Object.fromEntries(
    spec.getFunc(fn).inputs.map((input) => {
      const name = input.name.toString();
      const value = Object.hasOwn(args, name) ? args[name] : undefined;
      return [name, coerce(spec, input.type, value, `${fn}.${name}`, fill)];
    }),
  );
}

/** Stand-in values, so the settings can be checked before anything is made. */
function samples(amount: string, saved: Values["saved"]): Values {
  const account = StrKey.encodeEd25519PublicKey(Buffer.alloc(32));
  const made = StrKey.encodeContract(Buffer.alloc(32));
  return {
    token: made,
    contract: made,
    actors: Object.fromEntries(ACTORS.map((actor) => [actor, account])) as Values["actors"],
    amount: BigInt(amount) * 10_000_000n,
    now: BigInt(Math.floor(Date.now() / 1000)),
    deadline: BigInt(Math.floor(Date.now() / 1000) + 3600),
    saved,
  };
}

/** The contract's answer without its `Result` or `Option` wrapping. */
export function unwrapped(type: xdr.ScSpecTypeDef): xdr.ScSpecTypeDef {
  if (type.type === "scSpecTypeResult") return unwrapped(type.value.okType);
  if (type.type === "scSpecTypeOption") return unwrapped(type.value.valueType);
  return type;
}

/** The type `pick` points at inside `type`, if it points at anything. */
function picked(
  spec: contract.Spec,
  type: xdr.ScSpecTypeDef,
  pick: bigint | string,
): xdr.ScSpecTypeDef | undefined {
  if (type.type === "scSpecTypeTuple") {
    return typeof pick === "bigint" ? type.value.valueTypes[Number(pick)] : undefined;
  }
  if (type.type === "scSpecTypeVec") {
    return typeof pick === "bigint" ? type.value.elementType : undefined;
  }
  if (type.type !== "scSpecTypeUdt") return undefined;
  const name = type.value.name.toString();
  const entry = spec.entries.find((found) => found.value.name.toString() === name);
  if (entry?.type !== "scSpecEntryUdtStructV0") return undefined;
  return entry.value.fields.find((field) => field.name.toString() === `${pick}`)?.type;
}

export const functionNames = (spec: contract.Spec) =>
  spec
    .funcs()
    .map((fn) => fn.name.toString())
    .filter((name) => !name.startsWith("__"));

/** Checks the settings against the contract. Returns everything that is wrong. */
export function checkSettings(spec: contract.Spec, settings: Settings): string[] {
  const problems: string[] = [];
  const saved = new Map<string, { type: xdr.ScSpecTypeDef; value: unknown }>();
  const values = samples(settings.amount, saved);
  const names = functionNames(spec);

  const attempt = (check: () => unknown) => {
    try {
      check();
    } catch (error) {
      if (!(error instanceof SettingError)) throw error;
      problems.push(error.message);
    }
  };

  const checkArgs = (
    where: string,
    fn: string,
    args: Record<string, unknown>,
    missing: string[],
  ) => {
    const inputs = spec.getFunc(fn).inputs;
    const known = inputs.map((input) => input.name.toString());
    for (const key of Object.keys(args)) {
      if (known.includes(key)) continue;
      problems.push(`${where}: \`${fn}\` has no argument \`${key}\`.${suggest(key, known)}`);
    }
    const fill = filler(spec, values, missing);
    for (const input of inputs) {
      const name = input.name.toString();
      const value = Object.hasOwn(args, name) ? args[name] : undefined;
      attempt(() => coerce(spec, input.type, value, `${where}.args.${name}`, fill));
    }
  };

  const exists = (where: string, fn: string) => {
    if (names.includes(fn)) return true;
    if (fn === "TODO") {
      problems.push(`${where}.fn is still TODO. Choose one of: ${names.join(", ")}.`);
      return false;
    }
    problems.push(`${where}.fn: no function \`${fn}\`.${suggest(fn, names)}`);
    return false;
  };

  const hasConstructor = spec.funcs().some((fn) => fn.name.toString() === "__constructor");
  if (hasConstructor) {
    const missing = ["contract", "claimer"];
    checkArgs("constructor", "__constructor", settings.constructorArgs, missing);
  } else if (Object.keys(settings.constructorArgs).length > 0) {
    problems.push("constructor: this contract has no constructor.");
  }

  const checkStep = (where: string, one: Step, missing: string[]) => {
    if (!exists(where, one.fn)) return;
    checkArgs(where, one.fn, one.args, missing);
    if (one.as === "claimer" && missing.includes("claimer")) {
      problems.push(`${where}.as: \`claimer\` only exists in [claim] and [refund.claim].`);
    }
    if (one.save === undefined) return;
    const output = spec.getFunc(one.fn).outputs[0];
    if (BUILT_IN.includes(one.save) || saved.has(one.save)) {
      problems.push(`${where}.save: \`${one.save}\` is already taken.`);
    } else if (!output) {
      problems.push(`${where}.save: \`${one.fn}\` returns nothing to save.`);
    } else {
      saved.set(one.save, { type: unwrapped(output), value: undefined });
    }
  };

  for (const [i, one] of settings.setup.entries()) checkStep(`setup[${i}]`, one, ["claimer"]);
  checkStep("deposit", settings.deposit, ["claimer"]);
  checkStep("payout", settings.payout, ["claimer"]);
  if (settings.claim) checkStep("claim", settings.claim, []);
  if (settings.refund) {
    checkStep("refund", settings.refund, ["claimer"]);
    if (settings.refund.claim) checkStep("refund.claim", settings.refund.claim, []);
  }

  const read = settings.books;
  if (read && exists("books", read.fn)) {
    checkArgs("books", read.fn, read.args, ["claimer"]);
    const output = spec.getFunc(read.fn).outputs[0];
    let type = output && unwrapped(output);
    if (type && read.pick !== undefined) {
      const inner = picked(spec, type, read.pick);
      if (!inner) {
        problems.push(`books.pick: there is no \`${read.pick}\` in ${typeName(type)}.`);
        return problems;
      }
      type = unwrapped(inner);
    }
    if (!type || !isInteger(type)) {
      const found = type ? typeName(type) : "nothing";
      const help = "`pick` chooses one value from a tuple or a struct";
      problems.push(`books: \`${read.fn}\` gives ${found}, not a whole number. ${help}.`);
    }
  }
  return problems;
}

export function specOf(bytes: Uint8Array): contract.Spec {
  try {
    return contract.Spec.fromWasm(Buffer.from(bytes));
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new AdapterError([`this is not a contract WASM file: ${reason}`]);
  }
}

export function readWasm(path: string): Uint8Array {
  try {
    return readFileSync(path);
  } catch {
    throw new AdapterError([`cannot read the WASM file ${path}`]);
  }
}

/** Reads the adapter and its WASM file, and stops with every problem found. */
export function loadAdapter(path: string): Adapter {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    throw new AdapterError([`cannot read the adapter ${path}`]);
  }
  const settings = readSettings(text);
  const bytes = readWasm(resolve(dirname(path), settings.wasm));
  const spec = specOf(bytes);
  const problems = checkSettings(spec, settings);
  if (problems.length > 0) throw new AdapterError(problems);
  return { ...settings, bytes, spec };
}
