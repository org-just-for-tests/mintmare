// `mintmare init`: writes a starting adapter. It guesses from names, and writes TODO where it
// cannot, which stops a run until a person fills it in.
import type { contract, xdr } from "@stellar/stellar-sdk";
import { functionNames } from "./adapter.ts";
import { isInteger, typeName } from "./coerce.ts";

type Role = "setup" | "deposit" | "payout" | "claim" | "refund" | "books" | "constructor";

/** A value as TOML. A nested table stays a list of pairs so it can get its own header. */
type Guess = string | { table: [string, Guess][] } | { list: Guess[] };

interface State {
  spec: contract.Spec;
  role: Role;
  saved: { name: string; type: string } | undefined;
  extras: Map<string, string>;
  /** True when the contract has a refund, which needs a deadline that can be brought close. */
  refunds: boolean;
}

const quoted = (text: string) => JSON.stringify(text);
const TODO = quoted("TODO");

const has = (name: string, words: string) => new RegExp(`(^|_)(${words})s?(_|$)`, "i").test(name);

function guessAddress(name: string, state: State): string {
  if (has(name, "token|asset|currency")) return quoted("{token}");
  if (has(name, "admin|owner")) return quoted("{admin}");
  const payee = "winner|payee|claimer|recipient|beneficiary|member|to|who|user";
  if (state.role === "claim" && has(name, payee)) return quoted("{claimer}");
  const payer =
    "payer|depositor|funder|maintainer|sender|buyer|client|organizer|creator|from|caller";
  if (has(name, payer)) return quoted("{payer}");
  if (has(name, `${payee}|seller|worker|supplier`)) return quoted("{first}");
  if (has(name, "arbiter|relayer|treasury|guardian|oracle|resolver|collector")) {
    const found = state.extras.get(name) ?? `{extra${(state.extras.size % 4) + 1}}`;
    state.extras.set(name, found);
    return quoted(found);
  }
  return TODO;
}

function guessNumber(name: string, type: xdr.ScSpecTypeDef, state: State): string {
  // Numbers over 32 bits are written as text, so nothing is rounded.
  const small = type.type === "scSpecTypeU32" || type.type === "scSpecTypeI32";
  const plain = (digits: number) => (small ? `${digits}` : quoted(`${digits}`));
  if (has(name, "secs|seconds|duration|window")) return plain(has(name, "max") ? 86400 : 1);
  if (has(name, "deadline|expiry|expires|until|end_time|end"))
    return quoted(state.refunds ? "{deadline}" : "{now+3600}");
  if (has(name, "fee|bps|fee_bps|grace|delay|timeout")) return plain(0);
  if (has(name, "max|cap|limit")) return quoted("{amount*10}");
  if (has(name, "min")) return plain(1);
  if (has(name, "amount|value|sum|total|price")) return quoted("{amount}");
  if (has(name, "repo_id|repo|issue|number|nonce|seq|units")) return plain(1);
  return TODO;
}

function structOf(spec: contract.Spec, type: xdr.ScSpecTypeDef) {
  if (type.type !== "scSpecTypeUdt") return undefined;
  const name = type.value.name.toString();
  const entry = spec.entries.find((found) => found.value.name.toString() === name);
  return entry?.type === "scSpecEntryUdtStructV0" ? entry.value.fields : undefined;
}

/** Two payees for a list: plain addresses, or structs that split the money between them. */
function guessPayees(name: string, element: xdr.ScSpecTypeDef, state: State): Guess {
  const payees = [quoted("{first}"), quoted("{second}")];
  const named = has(name, "payee|winner|recipient|beneficiary|to|member");
  if (element.type === "scSpecTypeAddress") return named ? { list: payees } : TODO;
  const fields = structOf(state.spec, element);
  const who = fields?.filter((field) => field.type.type === "scSpecTypeAddress");
  if (!named || !fields || who?.length !== 1) return TODO;
  return {
    list: payees.map((payee) => ({
      table: fields.map((field): [string, Guess] => {
        const key = field.name.toString();
        if (field === who[0]) return [key, payee];
        return [key, has(key, "bps") ? "5000" : TODO];
      }),
    })),
  };
}

/** `undefined` means the argument is optional and is left out. */
function guess(name: string, type: xdr.ScSpecTypeDef, state: State): Guess | undefined {
  const saved = state.saved;
  const isSaved = saved && typeName(type) === saved.type && has(name, `${saved.name}|id`);
  if (isSaved) return quoted(`{${saved.name}}`);
  if (type.type === "scSpecTypeOption") return undefined;
  if (isInteger(type)) return guessNumber(name, type, state);
  if (type.type === "scSpecTypeAddress") return guessAddress(name, state);
  if (type.type === "scSpecTypeBool") return "false";
  if (type.type === "scSpecTypeVec") return guessPayees(name, type.value.elementType, state);
  const fields = structOf(state.spec, type);
  if (fields && !fields.every((field) => /^\d+$/.test(field.name.toString()))) {
    const table: [string, Guess][] = [];
    for (const field of fields) {
      const inner = guess(field.name.toString(), field.type, state);
      if (inner !== undefined) table.push([field.name.toString(), inner]);
    }
    return { table };
  }
  return TODO;
}

function inline(value: Guess): string {
  if (typeof value === "string") return value;
  if ("list" in value) return `[${value.list.map(inline).join(", ")}]`;
  return `{ ${value.table.map(([key, inner]) => `${key} = ${inline(inner)}`).join(", ")} }`;
}

/** The lines for one function's arguments. A struct argument gets a table of its own. */
function argLines(spec: contract.Spec, fn: string, header: string, state: State): string[] {
  const plain: string[] = [];
  const tables: string[] = [];
  for (const input of spec.getFunc(fn).inputs) {
    const name = input.name.toString();
    const value = guess(name, input.type, state);
    if (value === undefined) {
      plain.push(`# ${name} = ...   optional ${typeName(input.type)}, left out`);
    } else if (typeof value !== "string" && "table" in value) {
      const rows = value.table.map(([key, inner]) => `${key} = ${inline(inner)}`);
      tables.push("", `[${header}.${name}]`, ...rows);
    } else if (typeof value !== "string" && value.list.length > 0) {
      plain.push(`${name} = [`, ...value.list.map((item) => `  ${inline(item)},`), "]");
    } else {
      plain.push(`${name} = ${inline(value)}`);
    }
  }
  return plain.length + tables.length > 0 ? [`[${header}]`, ...plain, ...tables] : [];
}

function signature(spec: contract.Spec, fn: string): string {
  const { inputs, outputs } = spec.getFunc(fn);
  const args = inputs.map((input) => `${input.name.toString()}: ${typeName(input.type)}`);
  const back = outputs[0] ? ` -> ${typeName(outputs[0])}` : "";
  return `${fn}(${args.join(", ")})${back}`;
}

const firstMatch = (names: string[], patterns: RegExp[]) =>
  patterns.flatMap((pattern) => names.filter((name) => pattern.test(name)))[0];

const resultOf = (type: xdr.ScSpecTypeDef | undefined) =>
  type?.type === "scSpecTypeResult" ? type.value.okType : type;

function booksOf(spec: contract.Spec, names: string[]) {
  const reads = names.filter((name) => {
    const { inputs } = spec.getFunc(name);
    return inputs.every((input) => input.type.type === "scSpecTypeAddress");
  });
  return firstMatch(reads, [/^held$/, /^(held|escrowed|locked)(_|$)/, /(^|_)(held|balance)$/]);
}

export function adapterText(spec: contract.Spec, name: string, wasmPath: string): string {
  const names = functionNames(spec);
  const deposit = firstMatch(names, [
    /^deposit$/,
    /^fund$/,
    /^(deposit|fund|lock|escrow|commit|pay_in)(_|$)/,
    /(^|_)(deposit|fund)(_|$)/,
  ]);
  const payout = firstMatch(names, [
    /^payout$/,
    /^release$/,
    /^release_split$/,
    /^(payout|release|distribute|settle|pay)(_|$)/,
    /^withdraw(_|$)/,
  ]);
  const claim = firstMatch(names, [/^claim$/, /^claim(_|$)/]);
  const refund = firstMatch(names, [/^refund$/, /^refund_/]);
  // Some contracts keep a payer's saved refund apart from the payees' saved shares.
  const refundClaim = refund
    ? (firstMatch(names, [/^claim_refund$/, /^claim_(maintainer|payer|depositor|funder)$/]) ??
      claim)
    : undefined;
  const books = booksOf(spec, names);
  const setup = names.filter((fn) => /^(init|initialize|initialise|set_token|add_token)$/.test(fn));

  // An id the deposit returns, if a later step asks for one.
  const returned = deposit ? resultOf(spec.getFunc(deposit).outputs[0]) : undefined;
  const wantsId = [payout, claim, refund, refundClaim].some(
    (fn) => fn && spec.getFunc(fn).inputs.some((input) => has(input.name.toString(), "id")),
  );
  const isId = returned && /^(u32|u64|bytes<\d+>)$/.test(typeName(returned));
  const id = isId && wantsId ? { name: "id", type: typeName(returned) } : undefined;

  const extras = new Map<string, string>();
  const state = (role: Role): State => ({
    spec,
    role,
    extras,
    refunds: refund !== undefined,
    saved: ["payout", "claim", "refund"].includes(role) ? id : undefined,
  });

  const lines = [
    "# Written by `mintmare init`. Every value is guessed from a name, so read them all.",
    "# Placeholders: {token} {payer} {admin} {first} {second} {claimer} {contract} {amount}",
    "# {amount*N} {now+N} {deadline} {extra1} to {extra4}, and any name a step saves.",
    `name = ${quoted(name)}`,
    `wasm = ${quoted(wasmPath)}`,
    'amount = "1000"   # whole tokens; the runner adds the decimals',
  ];

  if (spec.funcs().some((fn) => fn.name.toString() === "__constructor")) {
    const args = argLines(spec, "__constructor", "constructor.args", state("constructor"));
    if (args.length > 0) lines.push("", ...args);
  }

  const step = (header: string, role: Role, fn: string | undefined, extra: string[] = []) => {
    lines.push("", header);
    const table = header.replaceAll("[", "").replaceAll("]", "");
    if (!fn) {
      lines.push(`fn = ${TODO}   # choose one of the functions below`, 'as = "payer"');
      return;
    }
    const args = argLines(spec, fn, `${table}.args`, state(role));
    const uses = (who: string) => args.some((line) => line.includes(`"{${who}}"`));
    let as = role === "claim" ? "claimer" : "payer";
    if (role === "setup") as = uses("admin") || !uses("payer") ? "admin" : "payer";
    if ((role === "payout" || role === "refund") && uses("admin") && !uses("payer")) as = "admin";
    // In [refund.claim] the one claiming is the payer.
    if (header === "[refund.claim]") as = uses("claimer") ? "claimer" : "payer";
    lines.push(`fn = ${quoted(fn)}`, `as = ${quoted(as)}`, ...extra);
    if (role === "deposit" && id) {
      lines.push(`save = ${quoted(id.name)}   # keep the return value as {${id.name}}`);
    }
    lines.push(...args);
  };

  for (const fn of setup) step("[[setup]]", "setup", fn);
  step("[deposit]", "deposit", deposit);
  step("[payout]", "payout", payout);
  if (claim) step("[claim]", "claim", claim);
  if (refund) {
    const wait =
      '# wait = "60"   # seconds before a refund is allowed; {deadline} is then that soon';
    step("[refund]", "refund", refund, [wait]);
    if (refundClaim) step("[refund.claim]", "claim", refundClaim);
  }

  lines.push("");
  if (books) {
    lines.push("[books]   # what the contract believes it holds", `fn = ${quoted(books)}`);
    const output = resultOf(spec.getFunc(books).outputs[0]);
    if (output && !isInteger(output)) {
      lines.push(`pick = ${TODO}   # which value of ${typeName(output)} is the books`);
    }
    lines.push(...argLines(spec, books, "books.args", state("books")));
  } else {
    lines.push(
      "# No function for the books was found, so check K1 will be skipped. If the contract can say",
      "# what it believes it holds, add:",
      "# [books]",
      '# fn = "..."',
    );
  }

  const used = new Set([...setup, deposit, payout, claim, refund, refundClaim, books]);
  const others = names.filter((fn) => !used.has(fn));
  if (others.length > 0) {
    lines.push("", "# The contract's other functions:");
    lines.push(...others.map((fn) => `#   ${signature(spec, fn)}`));
  }
  return `${lines.join("\n")}\n`;
}
