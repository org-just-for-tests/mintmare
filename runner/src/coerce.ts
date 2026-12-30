// Turns the adapter's settings into contract argument types, using the contract's own description.
import { type contract, StrKey, type xdr } from "@stellar/stellar-sdk";

/** A setting that does not fit the contract. The message says where. */
export class SettingError extends Error {
  override name = "SettingError";
}

/** Gives the value of `{name}` for an argument of this type. */
export type Fill = (name: string, type: xdr.ScSpecTypeDef, where: string) => unknown;

const RANGES: Record<string, [bigint, bigint]> = {
  scSpecTypeU32: [0n, 2n ** 32n - 1n],
  scSpecTypeI32: [-(2n ** 31n), 2n ** 31n - 1n],
  scSpecTypeU64: [0n, 2n ** 64n - 1n],
  scSpecTypeI64: [-(2n ** 63n), 2n ** 63n - 1n],
  scSpecTypeU128: [0n, 2n ** 128n - 1n],
  scSpecTypeI128: [-(2n ** 127n), 2n ** 127n - 1n],
  scSpecTypeTimepoint: [0n, 2n ** 64n - 1n],
  scSpecTypeDuration: [0n, 2n ** 64n - 1n],
};

export const isInteger = (type: xdr.ScSpecTypeDef) => type.type in RANGES;

/** A type as Rust writes it, more or less. */
export function typeName(type: xdr.ScSpecTypeDef): string {
  switch (type.type) {
    case "scSpecTypeOption":
      return `option<${typeName(type.value.valueType)}>`;
    case "scSpecTypeVec":
      return `vector<${typeName(type.value.elementType)}>`;
    case "scSpecTypeTuple":
      return `(${type.value.valueTypes.map(typeName).join(", ")})`;
    case "scSpecTypeMap":
      return `map<${typeName(type.value.keyType)}, ${typeName(type.value.valueType)}>`;
    case "scSpecTypeResult":
      return `result<${typeName(type.value.okType)}>`;
    case "scSpecTypeBytesN":
      return `bytes<${type.value.n}>`;
    case "scSpecTypeUdt":
      return type.value.name.toString();
    default:
      return type.type.replace("scSpecType", "").toLowerCase();
  }
}

function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      const swap = (row[j - 1] as number) + (a[i - 1] === b[j - 1] ? 0 : 1);
      next.push(Math.min(swap, (row[j] as number) + 1, (next[j - 1] as number) + 1));
    }
    row = next;
  }
  return row[b.length] as number;
}

/** " Did you mean `x`?" for the closest name, if any is close. */
export function suggest(name: string, known: readonly string[]): string {
  const ranked = known.map((other) => ({ other, far: distance(name, other) }));
  const best = ranked.sort((a, b) => a.far - b.far)[0];
  if (!best || best.far > Math.max(2, Math.floor(name.length / 3))) return "";
  return ` Did you mean \`${best.other}\`?`;
}

export const placeholderName = (value: unknown) =>
  typeof value === "string" ? /^\{([^{}]*)\}$/.exec(value)?.[1] : undefined;

const isTable = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const own = (table: Record<string, unknown>, key: string) =>
  Object.hasOwn(table, key) ? table[key] : undefined;

const shown = (value: unknown) =>
  typeof value === "bigint" ? `${value}` : (JSON.stringify(value) ?? String(value));

/** The value in the form the SDK takes for this type. `undefined` means it was left out. */
export function coerce(
  spec: contract.Spec,
  type: xdr.ScSpecTypeDef,
  value: unknown,
  where: string,
  fill: Fill,
): unknown {
  if (type.type === "scSpecTypeOption") {
    if (value === undefined || value === null) return null;
    return coerce(spec, type.value.valueType, value, where, fill);
  }
  const expects = typeName(type);
  const wrong = () => new SettingError(`${where}: expected ${expects}, got ${shown(value)}.`);
  if (value === undefined) throw new SettingError(`${where} is missing. It expects ${expects}.`);
  if (value === "TODO") throw new SettingError(`${where} is still TODO. It expects ${expects}.`);
  const name = placeholderName(value);
  if (name !== undefined) return fill(name, type, where);
  if (typeof value === "string" && /\{[a-z][^{}]*\}/i.test(value)) {
    throw new SettingError(`${where}: a placeholder must be the whole value, not part of one.`);
  }

  const range = RANGES[type.type];
  if (range) {
    const whole =
      typeof value === "bigint" ||
      (typeof value === "string" && /^-?\d+$/.test(value)) ||
      Number.isSafeInteger(value);
    if (!whole) throw wrong();
    const number = BigInt(value as string);
    if (number < range[0] || number > range[1]) {
      throw new SettingError(`${where}: ${number} does not fit in ${expects}.`);
    }
    return type.type === "scSpecTypeU32" || type.type === "scSpecTypeI32" ? Number(number) : number;
  }

  switch (type.type) {
    case "scSpecTypeBool":
      if (typeof value !== "boolean") throw wrong();
      return value;
    case "scSpecTypeString":
      if (typeof value !== "string") throw wrong();
      return value;
    case "scSpecTypeSymbol":
      if (typeof value !== "string" || !/^\w{0,32}$/.test(value)) throw wrong();
      return value;
    case "scSpecTypeAddress":
      if (
        typeof value !== "string" ||
        !(StrKey.isValidEd25519PublicKey(value) || StrKey.isValidContract(value))
      ) {
        throw wrong();
      }
      return value;
    case "scSpecTypeBytes":
    case "scSpecTypeBytesN": {
      let bytes: Uint8Array;
      if (value instanceof Uint8Array) bytes = value;
      else if (typeof value === "string" && /^(0x)?([0-9a-f]{2})*$/i.test(value)) {
        bytes = Buffer.from(value.replace(/^0x/i, ""), "hex");
      } else throw wrong();
      if (type.type === "scSpecTypeBytesN" && bytes.length !== type.value.n) {
        throw new SettingError(`${where}: expected ${type.value.n} bytes, got ${bytes.length}.`);
      }
      return bytes;
    }
    case "scSpecTypeVec": {
      if (!Array.isArray(value)) throw wrong();
      const element = type.value.elementType;
      return value.map((item, i) => coerce(spec, element, item, `${where}[${i}]`, fill));
    }
    case "scSpecTypeUdt":
      return userType(spec, type.value.name.toString(), value, where, fill);
    default:
      throw new SettingError(`${where}: the type ${expects} is not supported yet.`);
  }
}

/** A struct or an enum the contract declares. */
function userType(
  spec: contract.Spec,
  name: string,
  value: unknown,
  where: string,
  fill: Fill,
): unknown {
  const wrong = () => new SettingError(`${where}: expected ${name}, got ${shown(value)}.`);
  const entry = spec.entries.find(
    (found) => found.type.startsWith("scSpecEntryUdt") && found.value.name.toString() === name,
  );

  if (entry?.type === "scSpecEntryUdtStructV0") {
    const fields = entry.value.fields.map((field) => ({
      name: field.name.toString(),
      type: field.type,
    }));
    // A tuple struct has numbers for names and is written as a list.
    if (fields.every((field) => /^\d+$/.test(field.name))) {
      if (!Array.isArray(value) || value.length !== fields.length) throw wrong();
      return fields.map((field, i) => coerce(spec, field.type, value[i], `${where}[${i}]`, fill));
    }
    if (!isTable(value)) throw wrong();
    const names = fields.map((field) => field.name);
    for (const key of Object.keys(value)) {
      if (names.includes(key)) continue;
      throw new SettingError(`${where}: ${name} has no field \`${key}\`.${suggest(key, names)}`);
    }
    return Object.fromEntries(
      fields.map((field) => {
        const inner = own(value, field.name);
        return [field.name, coerce(spec, field.type, inner, `${where}.${field.name}`, fill)];
      }),
    );
  }

  if (entry?.type === "scSpecEntryUdtUnionV0") {
    const tag = typeof value === "string" ? value : isTable(value) ? own(value, "tag") : undefined;
    if (typeof tag !== "string") throw wrong();
    const cases = entry.value.cases;
    const found = cases.find((one) => one.value.name.toString() === tag);
    if (!found) {
      const names = cases.map((one) => one.value.name.toString());
      throw new SettingError(`${where}: ${name} has no case \`${tag}\`.${suggest(tag, names)}`);
    }
    const values = isTable(value) ? own(value, "values") : undefined;
    if (found.type === "scSpecUdtUnionCaseVoidV0") {
      if (values !== undefined) throw new SettingError(`${where}: \`${tag}\` takes no values.`);
      return { tag };
    }
    const types = found.value.type;
    if (!Array.isArray(values) || values.length !== types.length) {
      const list = types.map(typeName).join(", ");
      throw new SettingError(`${where}: \`${tag}\` needs values = [${list}].`);
    }
    return {
      tag,
      values: types.map((type, i) => coerce(spec, type, values[i], `${where}.values[${i}]`, fill)),
    };
  }

  if (entry?.type === "scSpecEntryUdtEnumV0") {
    const found = entry.value.cases.find(
      (one) =>
        one.name.toString() === value ||
        ((typeof value === "bigint" || typeof value === "number") &&
          BigInt(value) === BigInt(one.value)),
    );
    if (!found) throw wrong();
    return found.value;
  }

  throw new SettingError(`${where}: the type ${name} is not supported yet.`);
}
