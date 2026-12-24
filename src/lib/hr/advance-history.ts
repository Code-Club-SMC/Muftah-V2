import Big from "big.js";
import { OVERPAID_RECOVERY_PREFIX } from "@/lib/hr/salary-payments";

// One cut from a salary that paid back part of an advance.
export type AdvanceCut = { payrollMonth: string; amount: string; installmentNo: number };

// The input an advance's balance is worked out from.
export type AdvanceBalanceInput = {
  amount: string;
  status: string;
  installmentMonths: number;
  installmentAmount: string | null;
  cuts: AdvanceCut[];
  // Old advances were taken back whole from one payslip, with no installment rows.
  legacyCutMonth: string | null;
};

// Money was handed over only once an advance is approved. Pending and rejected advances owe nothing.
const GIVEN = new Set(["approved", "settled", "deducted"]);

/**
 * Taken, paid back and left for one advance, plus the next cut while some is left.
 * Example: Rs 30,000 in 3 installments with October and November cut: recovered 20,000, left 10,000,
 * next cut 10,000 (installment 3 of 3).
 */
export function advanceBalance(input: AdvanceBalanceInput) {
  const given = GIVEN.has(input.status);
  const cuts = [...input.cuts].sort((a, b) => a.installmentNo - b.installmentNo || a.payrollMonth.localeCompare(b.payrollMonth));
  if (given && cuts.length === 0 && input.legacyCutMonth) cuts.push({ payrollMonth: input.legacyCutMonth, amount: new Big(input.amount).toFixed(2), installmentNo: 1 });
  const recovered = cuts.reduce((sum, cut) => sum.plus(cut.amount), new Big(0));
  const owed = given ? new Big(input.amount).minus(recovered) : new Big(0);
  const left = owed.lt(0) ? new Big(0) : owed;
  let nextCut: { amount: string; installmentNo: number } | null = null;
  if (input.status === "approved" && left.gt(0)) {
    const installmentNo = cuts.length + 1;
    const months = Math.max(1, input.installmentMonths);
    const base = input.installmentAmount ? new Big(input.installmentAmount) : new Big(input.amount).div(months).round(2);
    const amount = installmentNo >= months || base.gt(left) ? left : base;
    nextCut = { amount: amount.toFixed(2), installmentNo };
  }
  return { given, cuts, recovered: recovered.toFixed(2), left: left.toFixed(2), nextCut };
}

export type SlipAdvance = { left: string; cut: string };

/**
 * What the employee still owed once this payslip was made and what this payslip paid back, or null when there was no advance to
 * show. Later cuts and later advances are left out, so reprinting an old payslip gives the same figure.
 * Example: Rs 30,000 in 3 installments. October's payslip says 20,000 left, November's 10,000,
 * December's 0, and January's shows nothing.
 */
export function advanceLeftOnSlip(input: {
  payrollMonth: string;
  slipCreatedAt: Date;
  advances: (AdvanceBalanceInput & { givenAt: Date })[];
}): SlipAdvance | null {
  let left = new Big(0);
  let cut = new Big(0);
  for (const advance of input.advances) {
    const all = advanceBalance(advance);
    const cuts = all.cuts.filter((cut) => cut.payrollMonth <= input.payrollMonth);
    if (!all.given || (!cuts.length && advance.givenAt > input.slipCreatedAt)) continue;
    for (const row of cuts) if (row.payrollMonth === input.payrollMonth) cut = cut.plus(row.amount);
    const owed = cuts.reduce((sum, row) => sum.minus(row.amount), new Big(advance.amount));
    if (owed.gt(0)) left = left.plus(owed);
  }
  return left.gt(0) || cut.gt(0) ? { left: left.toFixed(2), cut: cut.toFixed(2) } : null;
}

// Advances made by "take back overpaid salary" rather than asked for by the employee.
export const isOverpaidRecovery = (reason: string) => reason.startsWith(OVERPAID_RECOVERY_PREFIX);
