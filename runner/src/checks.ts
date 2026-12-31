// The checks K1 to K6 (section 9.4). They judge what a lane recorded and never touch the network.
import { isRefund, type RowId } from "./set.ts";

export type Payee = "good" | "bad";
export type Paid = Record<Payee, bigint>;
export type Copy = "A" | "B";

/** A call that failed, and what it left behind. */
export interface Refusal {
  step: string;
  code: number | undefined;
  /** True when your contract raised the error itself, not the token or another contract. */
  byContract: boolean;
  /** True when a HUGE amount does not fit the type the contract declares. */
  tooLarge?: boolean;
  /** What differs since before the call, which should be nothing. */
  changed: string | undefined;
}

export interface CopyRecord {
  copy: Copy;
  deposit: bigint;
  /** Set when a setup step or the deposit was refused, so there was nothing more to test. */
  refused: Refusal | undefined;
  /** What the contract really got. */
  received: bigint;
  /** What the contract says it holds, after the deposit. Absent without `[books]`. */
  books: bigint | undefined;
  /** What it said it held beyond what it really had, once the trouble had started. */
  shortfall: bigint;
  /** What each payee had received by the end of the payout, with the trouble still on. */
  during: Paid;
  /** What each had received by the end. */
  total: Paid;
  /** What came back to the payer, in a refund row. */
  returned: bigint;
  /** What the balance grew by with no transfer, in `GROWS`. */
  grown: bigint;
  /** What is still in the contract at the end. */
  held: bigint;
  refusals: Refusal[];
}

export interface LaneRecord {
  id: RowId;
  decimals: number;
  /** Who the contract pays. A contract that pays one person pays only `bad`. */
  payees: Payee[];
  minted: bigint;
  /** Every balance added up at the end. */
  supply: bigint;
  copies: CopyRecord[];
}

/** What the GOOD lane showed: how a normal token is split, for each payee order. */
export interface Control {
  deposit: bigint;
  paid: Partial<Record<Copy, Paid>>;
  /** What the payer got back in `REFUND`. */
  returned?: bigint;
}

export type Verdict = "PASS" | "NOTE" | "FAIL" | "SKIP" | "ERROR";
export type CheckId = "K1" | "K2" | "K3" | "K4" | "K5" | "K6" | "SUM";

export interface Finding {
  /** Absent for a remark that is not one of the checks. */
  id?: CheckId;
  result: Exclude<Verdict, "ERROR">;
  detail: string;
}

/** Base units as whole tokens. */
export function amount(units: bigint, decimals: number): string {
  const sign = units < 0n ? "-" : "";
  const digits = (units < 0n ? -units : units).toString().padStart(decimals + 1, "0");
  const whole = digits.slice(0, digits.length - decimals);
  const part = digits.slice(digits.length - decimals).replace(/0+$/, "");
  return `${sign}${whole}${part ? `.${part}` : ""}`;
}

const APPLIES: Record<RowId, readonly CheckId[]> = {
  GOOD: ["K1", "K2", "K3", "K4", "K5"],
  NOTRUST: ["K2", "K3", "K4", "K5"],
  FROZEN: ["K2", "K3", "K4", "K5"],
  CLAWBACK: ["K2", "K5"],
  GATED: ["K4", "K6"],
  FEE: ["K1", "K2", "K5"],
  NOOP: ["K1", "K2", "K5"],
  DECIMALS: ["K1", "K2", "K3", "K4", "K5", "SUM"],
  TRAP: ["K3", "K4", "K5"],
  LIAR: ["K3", "K4", "K5"],
  GROWS: ["K2", "K3", "K4", "K5"],
  HUGE: ["K1", "K2", "K3", "K4", "K5"],
  REFUND: ["K3", "K4", "K5"],
  "REFUND-FROZEN": ["K3", "K4", "K5"],
  "REFUND-NOTRUST": ["K3", "K4", "K5"],
};

const pass = (id: CheckId): Finding => ({ id, result: "PASS", detail: "" });
const fail = (id: CheckId, detail: string): Finding => ({ id, result: "FAIL", detail });

/** `good` and `bad` only tell two payees apart. */
const nameOf = (record: LaneRecord, payee: Payee) =>
  record.payees.length === 1 ? "the payee" : payee;

function judgeCopy(record: LaneRecord, one: CopyRecord, control: Control | undefined): Finding[] {
  const { id, payees } = record;
  const show = (units: bigint) => amount(units, record.decimals);
  const two = payees.length === 2;
  /** The payee's share of this deposit, going by the normal token. */
  const share = (payee: Payee) => {
    const normal = control?.paid[one.copy];
    return normal && control ? (normal[payee] * one.deposit) / control.deposit : undefined;
  };
  // Without a control to compare with, or when a fee changes the sum, anything counts.
  const got = (payee: Payee, paid: Paid) => {
    const wanted = id === "FEE" || id === "NOOP" ? undefined : share(payee);
    // HUGE scales up whatever the normal run rounded off, so one unit of that is allowed for.
    const slack = id === "HUGE" && control ? one.deposit / control.deposit : 0n;
    return wanted === undefined ? paid[payee] > 0n : paid[payee] >= wanted - slack;
  };
  const gotOf = (payee: Payee, paid: Paid) => {
    const wanted = share(payee);
    const of = wanted === undefined ? "" : ` of ${show(wanted)}`;
    return `${nameOf(record, payee)} got ${show(paid[payee])}${of}`;
  };

  /** K3 for a refund row: did the payer get back what they get with no trouble? */
  const refunded = (): Finding => {
    const normal = control?.returned;
    const wanted =
      normal === undefined || !control ? undefined : (normal * one.deposit) / control.deposit;
    if (wanted === undefined ? one.returned > 0n : one.returned >= wanted) return pass("K3");
    const of = wanted === undefined ? "" : ` of ${show(wanted)}`;
    // In the control a refusal is most likely the adapter's mistake, so say which it was.
    const no = id === "REFUND" ? one.refusals.find((found) => found.step === "refund") : undefined;
    const why = no?.code === undefined ? "" : `; the refund was refused with error ${no.code}`;
    const left = `${show(one.held)} is still in the contract`;
    return fail("K3", `payer got back ${show(one.returned)}${of}${why}; ${left}`);
  };

  const checks: Record<CheckId, () => Finding | undefined> = {
    K1: () => {
      if (one.books === undefined) {
        const help = "add [books] to the adapter to check what the contract records";
        return { id: "K1", result: "SKIP", detail: help };
      }
      if (one.books <= one.received) return pass("K1");
      return fail("K1", `recorded ${show(one.books)}, received ${show(one.received)}`);
    },
    K2: () => {
      // After a clawback the question is whether anything gets out, however many are paid.
      if (id === "CLAWBACK") {
        if (one.total.good + one.total.bad > 0n || one.held === 0n) return pass("K2");
        return fail("K2", `nobody could be paid; ${show(one.held)} is stuck in the contract`);
      }
      if (!two) return undefined;
      // For the control both must be paid. Otherwise only `good` can be expected to be.
      const who: Payee[] = id === "GOOD" || id === "HUGE" ? payees : ["good"];
      const missing = who.find((payee) => !got(payee, one.during));
      if (!missing) return pass("K2");
      // Only these two lanes put `bad` in trouble before this point and still expect `good` paid.
      const trouble = id === "NOTRUST" || id === "FROZEN";
      const why = trouble ? " in the payout with `bad` in trouble" : "";
      return fail("K2", `${gotOf(missing, one.during)}${why}`);
    },
    K3: () => {
      if (isRefund(id)) return refunded();
      // A lying token cheats both payees, so both must get theirs afterwards.
      const who: Payee[] = id === "LIAR" ? payees : ["bad"];
      const missing = who.find((payee) => !got(payee, one.total));
      if (!missing) return pass("K3");
      const left = `${show(one.held)} is still in the contract`;
      return fail("K3", `${gotOf(missing, one.total)}; ${left}`);
    },
    K4: () => {
      const broke = one.refusals.find((refusal) => refusal.changed !== undefined);
      if (!broke) return pass("K4");
      return fail("K4", `${broke.step} failed but ${broke.changed}`);
    },
    K5: () => {
      if (record.supply <= record.minted) return pass("K5");
      const found = `balances add up to ${show(record.supply)}`;
      return fail("K5", `${found}, but only ${show(record.minted)} was made`);
    },
    K6: () => {
      const refusal = one.refused;
      if (!refusal || refusal.byContract) return pass("K6");
      const code = refusal.code === undefined ? "no error number" : `error ${refusal.code}`;
      const detail = `the refusal (${code}) came from the token, not your contract`;
      return { id: "K6", result: "NOTE", detail };
    },
    SUM: () => {
      const paid = one.total.good + one.total.bad;
      const normal = control?.paid[one.copy];
      // What the contract keeps as its own fee with a normal token, rounding allowed for.
      const kept = normal && control ? control.deposit - normal.good - normal.bad : 0n;
      const fee = control && kept > 0n ? (kept * one.deposit) / control.deposit : 0n;
      const off = one.deposit - fee - paid;
      if (kept > 0n ? off >= -1n && off <= 1n : off === 0n) return pass("SUM");
      const left = `${show(one.held)} is left in the contract`;
      const detail = `payouts add up to ${show(paid)} of ${show(one.deposit)}; ${left}`;
      return fail("SUM", detail);
    },
  };
  return APPLIES[id].flatMap((check) => checks[check]() ?? []);
}

/** The remark about a clawback: what is missing, who got what, and what is left. */
function clawbackNote(
  record: LaneRecord,
  one: CopyRecord,
  control: Control | undefined,
): Finding | undefined {
  if (record.id !== "CLAWBACK" || one.shortfall <= 0n) return undefined;
  const show = (units: bigint) => amount(units, record.decimals);
  const got = record.payees
    .map((payee) => `${nameOf(record, payee)} got ${show(one.total[payee])}`)
    .join(", ");
  const normal = control?.paid[one.copy];
  const owed = record.payees
    .filter((payee) => one.total[payee] === 0n)
    .reduce(
      (sum, p) => sum + (normal && control ? (normal[p] * one.deposit) / control.deposit : 0n),
      0n,
    );
  const left = one.held > 0n ? `; ${show(one.held)} is still held` : "";
  const due = owed > 0n ? ` and ${show(owed)} is owed` : "";
  const detail = `contract owes ${show(one.shortfall)} more than it holds; ${got}${left}${due}`;
  return { result: "NOTE", detail };
}

/** The remark about a balance that grew: what nobody was given. */
function growthNote(record: LaneRecord, one: CopyRecord): Finding | undefined {
  if (record.id !== "GROWS" || one.grown <= 0n || one.held <= 0n) return undefined;
  const show = (units: bigint) => amount(units, record.decimals);
  const detail = `the balance grew by ${show(one.grown)}; ${show(one.held)} is left in the contract`;
  return { result: "NOTE", detail };
}

/** A contract that would not take the deposit leaves nothing else to check. */
function refusedFindings(record: LaneRecord, one: CopyRecord, refusal: Refusal): Finding[] {
  const code = refusal.code === undefined ? "" : ` with error ${refusal.code}`;
  const why = refusal.tooLarge ? ", having no room for an amount this large" : "";
  const what = `the contract refused at ${refusal.step}${code}${why}`;
  if (record.id === "GOOD" || record.id === "REFUND") return [{ result: "FAIL", detail: what }];
  const findings = judgeCopy({ ...record, id: "GATED" }, one, undefined).filter(
    (finding) => record.id === "GATED" || finding.id === "K4",
  );
  if (record.id === "GATED") return findings;
  // Refusing a token that loses money on the way in is exactly right.
  if (record.id === "FEE" || record.id === "NOOP") {
    return [...findings, { result: "PASS", detail: "refused the deposit" }];
  }
  return [...findings, { result: "NOTE", detail: `${what}, so the rest was not tested` }];
}

const WEIGHT: Record<Verdict, number> = { ERROR: 4, FAIL: 3, NOTE: 2, PASS: 1, SKIP: 0 };

export const worst = (all: Verdict[]) =>
  all.reduce<Verdict>((a, b) => (WEIGHT[b] > WEIGHT[a] ? b : a), "SKIP");

/** The checks on every copy. For each check the worse result is kept. */
export function judge(record: LaneRecord, control: Control | undefined): Finding[] {
  const all = record.copies.flatMap((one) => {
    if (one.refused) return refusedFindings(record, one, one.refused);
    const note = clawbackNote(record, one, control) ?? growthNote(record, one);
    return [...judgeCopy(record, one, control), ...(note ? [note] : [])];
  });
  return merge(all);
}

/** Each check once, with its worst result, in the order K1 to K6. Other remarks come last. */
export function merge(all: Finding[]): Finding[] {
  const kept = new Map<string, Finding>();
  for (const finding of all) {
    // The same remark about two decimal settings is still one remark.
    const key = finding.id ?? finding.detail.replace(/ \(\d+ decimals\)$/, "");
    const before = kept.get(key);
    if (!before || WEIGHT[finding.result] > WEIGHT[before.result]) kept.set(key, finding);
  }
  const order = [...kept.values()];
  return order.sort((a, b) => (a.id ?? "Z").localeCompare(b.id ?? "Z"));
}

/** A lane's one word. A K6 note is advice and does not take a PASS away. */
export function verdictOf(findings: Finding[]): Verdict {
  return worst(
    findings.map((finding) =>
      finding.id === "K6" && finding.result === "NOTE" ? "PASS" : finding.result,
    ),
  );
}
