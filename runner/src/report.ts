// The table and the JSON (section 9.5).
import type { Finding, Verdict } from "./checks.ts";
import type { Sent } from "./lane.ts";
import { isRefund, type RowId } from "./set.ts";

export interface Row {
  id: RowId;
  verdict: Verdict;
  findings: Finding[];
  /** Why the lane could not be finished. */
  error?: string;
  /** True when the network was the reason, not the adapter or Mintmare. */
  network?: boolean;
  contracts: string[];
  calls: (Sent & { decimals?: number; link?: string })[];
}

export interface Outcome {
  rows: Row[];
  /** False when GOOD did not pass, so nothing else means anything. */
  controlPassed: boolean;
  /** Why the refund rows say nothing: no [refund], or `REFUND` itself failed or was not finished. */
  refunds?: "untested" | "failed" | "unfinished";
  deployments: number;
}

export interface Report extends Outcome {
  version: string;
  network: string;
  contract: { file: string; sha256: string };
  seconds: number;
  exitCode: number;
}

/** 0 no FAIL, 1 a FAIL, 2 bad settings or control, 3 network trouble. */
export function exitCode({ rows, controlPassed, refunds }: Outcome): number {
  if (rows.some((row) => row.network)) return 3;
  if (!controlPassed || refunds === "failed") return 2;
  if (rows.some((row) => row.verdict === "ERROR")) return 2;
  return rows.some((row) => row.verdict === "FAIL") ? 1 : 0;
}

export const NOT_WORKING =
  "The adapter or the contract does not work with a normal token. Fix that first.";

/** The line for one token: its word, the most telling detail, and the checks it is about. */
function line(row: Row, width = 10): string {
  const { verdict, findings } = row;
  const checked = findings.filter((finding) => finding.id !== "K6");
  const main = checked.find((finding) => finding.result === verdict && finding.detail !== "");
  const note = findings.find((finding) => finding.id === "K6" && finding.result === "NOTE");
  const skipped = findings.find((finding) => finding.result === "SKIP");
  // An error from the SDK can run to many lines; the report keeps all of it.
  let detail = row.error?.split("\n")[0]?.slice(0, 120) ?? main?.detail ?? "";
  let ids: (string | undefined)[] = [];
  if (verdict === "FAIL") {
    ids = findings.filter((finding) => finding.result === "FAIL").map((finding) => finding.id);
  } else if (!detail && note) {
    detail = `note: ${note.detail}`;
    ids = ["K6"];
  } else if (!detail && skipped) {
    detail = `${skipped.id} skipped: ${skipped.detail}`;
  } else if (!detail) {
    detail = checked.find((finding) => !finding.id)?.detail ?? "";
  }
  const tail = ids.filter(Boolean).join(" ");
  const text = `  ${row.id.padEnd(width)}${verdict.padEnd(6)}${detail}`;
  return tail ? `${text}  ${tail}` : text.trimEnd();
}

/** Rare enough that a FAIL on them is not an emergency (section 5). */
const RARE: RowId[] = ["FEE", "NOOP", "TRAP", "LIAR", "GROWS", "HUGE"];

export function tableText(report: Report): string {
  const { rows, contract } = report;
  const short = contract.sha256.slice(0, 8);
  const head = `mintmare ${report.version}   ${report.network}   ${contract.file} (sha256 ${short}...)`;
  const out = [head, ""];
  if (!report.controlPassed) {
    const good = rows.find((row) => row.id === "GOOD");
    if (good?.network) out.push("The network gave no answer, so nothing was judged.");
    else if (good?.verdict === "ERROR")
      out.push("GOOD could not be tested, so nothing was judged.");
    else out.push(NOT_WORKING);
    if (good) out.push("", line(good));
  } else {
    // The refund rows have longer names, so their table is wider.
    const width = rows.some((row) => isRefund(row.id)) ? 16 : 10;
    out.push(...rows.map((row) => line(row, width)), "");
    const count = (verdict: Verdict) => rows.filter((row) => row.verdict === verdict).length;
    const failed = count("FAIL");
    const summary = [failed > 0 ? `${failed} failed.` : "Nothing failed."];
    if (count("ERROR") > 0) summary.push(`${count("ERROR")} could not be tested.`);
    out.push(summary.join(" "));
    if (rows.some((row) => row.verdict === "FAIL" && RARE.includes(row.id))) {
      out.push(
        "FEE, NOOP, TRAP, LIAR, GROWS and HUGE are rare and need someone to accept a custom token.",
      );
    }
    const rest = "so the other refund rows were not judged";
    if (report.refunds === "failed") {
      out.push(`The refund does not work with a normal token, ${rest}.`);
    }
    if (report.refunds === "unfinished") out.push(`REFUND could not be tested, ${rest}.`);
    if (report.refunds === "untested") {
      out.push("The refund path was not tested: the adapter has no [refund].");
    }
  }
  out.push("Details and transaction links: .mintmare/report.json");
  return out.join("\n");
}

export const jsonText = (report: Report) =>
  JSON.stringify(report, (_, value) => (typeof value === "bigint" ? `${value}` : value), 2);
