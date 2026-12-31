// The checks on made-up histories: every PASS, FAIL, NOTE and SKIP. No network.
import { describe, expect, it } from "vitest";
import {
  amount,
  type Control,
  type CopyRecord,
  judge,
  type LaneRecord,
  verdictOf,
} from "../src/checks.ts";
import type { RowId } from "../src/set.ts";

const control: Control = {
  deposit: 1000n,
  paid: { A: { good: 500n, bad: 500n }, B: { good: 500n, bad: 500n } },
};

const copy = (change: Partial<CopyRecord> = {}): CopyRecord => ({
  copy: "A",
  deposit: 1000n,
  refused: undefined,
  received: 1000n,
  books: 1000n,
  shortfall: 0n,
  during: { good: 500n, bad: 500n },
  total: { good: 500n, bad: 500n },
  returned: 0n,
  grown: 0n,
  held: 0n,
  refusals: [],
  ...change,
});

const lane = (id: RowId, one: Partial<CopyRecord> = {}): LaneRecord => ({
  id,
  decimals: 0,
  payees: ["good", "bad"],
  minted: 2000n,
  supply: 2000n,
  copies: [copy(one)],
});

const of = (record: LaneRecord, id: string) =>
  judge(record, control).find((finding) => finding.id === id);

describe("the checks", () => {
  it("K1: the books may say less than arrived, never more", () => {
    expect(of(lane("FEE", { received: 990n, books: 990n }), "K1")?.result).toBe("PASS");
    expect(of(lane("FEE", { received: 990n, books: 989n }), "K1")?.result).toBe("PASS");
    expect(of(lane("FEE", { received: 990n }), "K1")).toMatchObject({
      result: "FAIL",
      detail: "recorded 1000, received 990",
    });
    expect(of(lane("FEE", { books: undefined }), "K1")).toMatchObject({ result: "SKIP" });
    expect(of(lane("FEE", { books: undefined }), "K1")?.detail).toContain("add [books]");
  });

  it("K2 and K3: good while bad is in trouble, then bad", () => {
    const none = { good: 0n, bad: 0n };
    const blocked = lane("FROZEN", { during: none, total: { good: 500n, bad: 500n } });
    expect(of(blocked, "K2")).toMatchObject({ result: "FAIL" });
    expect(of(blocked, "K3")).toMatchObject({ result: "PASS" });
    const lost = lane("FROZEN", { total: { good: 500n, bad: 0n }, held: 500n });
    expect(of(lost, "K3")?.detail).toBe("bad got 0 of 500; 500 is still in the contract");
  });

  it("blames `bad` only in the lanes where `bad` has the trouble", () => {
    const nobody = { during: { good: 0n, bad: 0n } };
    expect(of(lane("FROZEN", nobody), "K2")?.detail).toContain("with `bad` in trouble");
    expect(of(lane("FEE", nobody), "K2")?.detail).toBe("good got 0 of 500");
  });

  it("K4, K5 and K6", () => {
    const changed = { step: "payout", code: 10, byContract: false, changed: "good went up" };
    expect(of(lane("TRAP", { refusals: [changed] }), "K4")?.detail).toBe(
      "payout failed but good went up",
    );
    expect(of({ ...lane("TRAP"), supply: 2001n }, "K5")?.result).toBe("FAIL");

    const refusal = { step: "deposit", code: 11, byContract: false, changed: undefined };
    const byToken = judge(lane("GATED", { refused: refusal }), control);
    expect(byToken.find((one) => one.id === "K6")?.result).toBe("NOTE");
    expect(verdictOf(byToken)).toBe("PASS");
    const own = lane("GATED", { refused: { ...refusal, byContract: true } });
    expect(of(own, "K6")?.result).toBe("PASS");
  });

  it("a refused deposit passes for a token that loses money, and is a note otherwise", () => {
    const refused = { step: "deposit", code: 1, byContract: true, changed: undefined };
    expect(verdictOf(judge(lane("NOOP", { refused }), control))).toBe("PASS");
    expect(verdictOf(judge(lane("FROZEN", { refused }), control))).toBe("NOTE");
    expect(verdictOf(judge(lane("GOOD", { refused }), undefined))).toBe("FAIL");
  });

  it("DECIMALS: the payouts add up to the deposit, less the contract's own fee", () => {
    const uneven = { deposit: 1001n, received: 1001n, books: 1001n };
    const exact = { during: { good: 500n, bad: 501n }, total: { good: 500n, bad: 501n } };
    expect(of(lane("DECIMALS", { ...uneven, ...exact }), "SUM")?.result).toBe("PASS");
    const short = { total: { good: 500n, bad: 500n }, held: 1n };
    expect(of(lane("DECIMALS", { ...uneven, ...short }), "SUM")).toMatchObject({
      result: "FAIL",
      detail: "payouts add up to 1000 of 1001; 1 is left in the contract",
    });
    // With a 2% fee on a normal token, 981 of 1001 is right, one unit either way.
    const withFee: Control = { deposit: 1000n, paid: { A: { good: 490n, bad: 490n } } };
    const paid = { ...uneven, total: { good: 490n, bad: 491n } };
    const found = judge(lane("DECIMALS", paid), withFee).find((one) => one.id === "SUM");
    expect(found?.result).toBe("PASS");
  });

  it("writes base units as whole tokens", () => {
    expect(amount(10_000_000_000n, 7)).toBe("1000");
    expect(amount(4_910_000n, 7)).toBe("0.491");
    expect(amount(10n ** 21n + 1n, 18)).toBe("1000.000000000000000001");
    expect(amount(-5n, 0)).toBe("-5");
  });
});

// One test for each example of K2 after a clawback in section 9.4: 600 is left of 1,000.
describe("K2 after a clawback", () => {
  const judged = (change: Partial<CopyRecord>, payees: LaneRecord["payees"] = ["good", "bad"]) => {
    const record = { ...lane("CLAWBACK", { shortfall: 400n, ...change }), payees };
    const findings = judge(record, control);
    const note = findings.find((one) => one.id === undefined)?.detail;
    return { findings, note, verdict: verdictOf(findings) };
  };

  it("paid 300 and 300: pass, with the note", () => {
    const got = judged({ total: { good: 300n, bad: 300n } });
    expect(got.verdict).toBe("NOTE");
    expect(got.note).toBe("contract owes 400 more than it holds; good got 300, bad got 300");
  });

  it("first gets 500, the second share is saved: pass, with what is held and owed", () => {
    const got = judged({ total: { good: 500n, bad: 0n }, held: 100n });
    expect(got.verdict).toBe("NOTE");
    expect(got.note).toContain("100 is still held and 500 is owed");
  });

  it("the payout fails and so does trying again: FAIL K2", () => {
    const got = judged({ total: { good: 0n, bad: 0n }, held: 600n });
    expect(got.verdict).toBe("FAIL");
    expect(got.findings.find((one) => one.id === "K2")?.detail).toBe(
      "nobody could be paid; 600 is stuck in the contract",
    );
  });

  it("a contract that pays one person, and pays what is left: pass, with the note", () => {
    const got = judged({ total: { good: 0n, bad: 600n } }, ["bad"]);
    expect(got.findings.map((one) => [one.id, one.result])).toEqual([
      ["K2", "PASS"],
      ["K5", "PASS"],
      [undefined, "NOTE"],
    ]);
    expect(got.note).toContain("the payee got 600");
    expect(got.verdict).toBe("NOTE");
  });

  it("a contract that pays one person and cannot pay at all: FAIL K2", () => {
    const got = judged({ total: { good: 0n, bad: 0n }, held: 600n }, ["bad"]);
    expect(got.verdict).toBe("FAIL");
    expect(got.findings.find((one) => one.id === "K2")?.detail).toBe(
      "nobody could be paid; 600 is stuck in the contract",
    );
  });

  it("and in no other lane does one payee use K2", () => {
    const record = { ...lane("FROZEN"), payees: ["bad" as const] };
    expect(judge(record, control).map((one) => one.id)).not.toContain("K2");
  });
});

describe("K3 for a refund", () => {
  const back: Control = { deposit: 1000n, paid: {}, returned: 990n };
  const k3 = (one: Partial<CopyRecord>, against: Control | undefined = back) =>
    judge(lane("REFUND-FROZEN", one), against).find((finding) => finding.id === "K3");

  it("asks for what the payer gets back with no trouble, a fee and all", () => {
    expect(k3({ returned: 990n, held: 0n })?.result).toBe("PASS");
    expect(k3({ returned: 989n, held: 1n })?.detail).toBe(
      "payer got back 989 of 990; 1 is still in the contract",
    );
  });

  it("takes anything at all in REFUND itself", () => {
    const control = (returned: bigint) =>
      judge(lane("REFUND", { returned }), undefined).find((finding) => finding.id === "K3");
    expect(control(1n)?.result).toBe("PASS");
    expect(control(0n)?.result).toBe("FAIL");
  });
});

describe("LIAR, GROWS and HUGE", () => {
  const find = (record: LaneRecord, id: string) => of(record, id);

  it("asks that both payees get theirs after the lying stops", () => {
    const only = lane("LIAR", { total: { good: 0n, bad: 500n }, held: 500n });
    expect(find(only, "K3")?.detail).toBe("good got 0 of 500; 500 is still in the contract");
    expect(find(lane("LIAR"), "K3")?.result).toBe("PASS");
  });

  it("allows a huge payout one unit of the normal run's rounding, and no more", () => {
    const deposit = 10n ** 35n;
    const unit = deposit / control.deposit;
    const paid = (short: bigint) => ({ good: deposit / 2n - short, bad: deposit / 2n });
    const one = (short: bigint) =>
      lane("HUGE", { deposit, during: paid(short), total: paid(short) });
    expect(find(one(unit), "K2")?.result).toBe("PASS");
    expect(find(one(unit + 1n), "K2")?.result).toBe("FAIL");
  });

  it("notes what a grown balance left in the contract, and nothing when all of it went out", () => {
    const note = (held: bigint) =>
      judge(lane("GROWS", { grown: 100n, held }), control).find((one) => one.result === "NOTE");
    expect(note(100n)?.detail).toBe("the balance grew by 100; 100 is left in the contract");
    expect(note(0n)).toBeUndefined();
  });
});
