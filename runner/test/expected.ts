// Section 12 of BUILD.md, word for word, and a run's rows written the same way.
import type { Outcome } from "../src/report.ts";

export const EXPECTED = {
  careless: {
    GOOD: "PASS",
    NOTRUST: "FAIL K2",
    FROZEN: "FAIL K2",
    CLAWBACK: "FAIL K2",
    GATED: "PASS NOTE K6",
    FEE: "FAIL K1",
    NOOP: "FAIL K1",
    DECIMALS: "PASS",
    TRAP: "PASS",
    LIAR: "FAIL K3",
    GROWS: "NOTE",
    HUGE: "FAIL K2",
    REFUND: "PASS",
    "REFUND-FROZEN": "FAIL K3",
    "REFUND-NOTRUST": "FAIL K3",
  },
  careful: {
    GOOD: "PASS",
    NOTRUST: "PASS",
    FROZEN: "PASS",
    CLAWBACK: "NOTE",
    GATED: "PASS NOTE K6",
    FEE: "PASS",
    NOOP: "PASS",
    DECIMALS: "PASS",
    TRAP: "PASS",
    LIAR: "PASS",
    GROWS: "NOTE",
    HUGE: "PASS",
    REFUND: "PASS",
    "REFUND-FROZEN": "PASS",
    "REFUND-NOTRUST": "PASS",
  },
} as const;

/** The verdict, the first failed check, and a K6 note. */
export const summary = ({ rows }: Outcome) =>
  Object.fromEntries(
    rows.map((row) => {
      const failed = row.findings.find((one) => one.result === "FAIL");
      const k6 = row.findings.some((one) => one.id === "K6" && one.result === "NOTE");
      const words = [row.verdict, failed?.id, k6 ? "NOTE K6" : undefined];
      return [row.id, words.filter(Boolean).join(" ")];
    }),
  );
