import { describe, expect, it } from "vitest";
import { advanceBalance, advanceLeftOnSlip, isOverpaidRecovery } from "./advance-history";
import { overpaidRecoveryReason } from "./salary-payments";

const base = { amount: "30000.00", status: "approved", installmentMonths: 3, installmentAmount: "10000.00", cuts: [], legacyCutMonth: null };
const cut = (payrollMonth: string, amount: string, installmentNo: number) => ({ payrollMonth, amount, installmentNo });

describe("advance balance", () => {
  it("shows what is paid back, what is left and the next cut", () => {
    const result = advanceBalance({ ...base, cuts: [cut("2026-11-01", "10000.00", 2), cut("2026-10-01", "10000.00", 1)] });
    expect([result.recovered, result.left, result.nextCut]).toEqual(["20000.00", "10000.00", { amount: "10000.00", installmentNo: 3 }]);
    expect(result.cuts.map((row) => row.installmentNo)).toEqual([1, 2]);
  });

  it("is fully paid back once settled, with no next cut", () => {
    const cuts = [cut("2026-10-01", "10000.00", 1), cut("2026-11-01", "10000.00", 2), cut("2026-12-01", "10000.00", 3)];
    expect(advanceBalance({ ...base, status: "settled", cuts })).toMatchObject({ recovered: "30000.00", left: "0.00", nextCut: null });
  });

  it("owes nothing while pending or rejected", () => {
    expect(advanceBalance({ ...base, status: "pending" })).toMatchObject({ given: false, left: "0.00", nextCut: null });
    expect(advanceBalance({ ...base, status: "rejected" })).toMatchObject({ given: false, left: "0.00" });
  });

  it("takes the last installment as whatever is left", () => {
    const result = advanceBalance({ ...base, amount: "10000.00", installmentAmount: "3333.33", cuts: [cut("2026-10-01", "3333.33", 1), cut("2026-11-01", "3333.33", 2)] });
    expect(result.nextCut).toEqual({ amount: "3333.34", installmentNo: 3 });
  });

  it("reads an old one-shot deduction as one full cut", () => {
    const result = advanceBalance({ ...base, status: "deducted", installmentMonths: 1, installmentAmount: null, legacyCutMonth: "2026-09-01" });
    expect([result.recovered, result.left, result.cuts]).toEqual(["30000.00", "0.00", [cut("2026-09-01", "30000.00", 1)]]);
  });

  it("knows an overpaid salary recovery by its reason", () => {
    expect(isOverpaidRecovery(overpaidRecoveryReason("2026-11-01"))).toBe(true);
    expect(isOverpaidRecovery("Wedding")).toBe(false);
  });
});

describe("advance left on a payslip", () => {
  const cuts = [cut("2026-10-01", "10000.00", 1), cut("2026-11-01", "10000.00", 2), cut("2026-12-01", "10000.00", 3)];
  const advance = { ...base, status: "settled", cuts, givenAt: new Date("2026-10-05") };
  const slip = (month: string, advances = [advance]) =>
    advanceLeftOnSlip({ payrollMonth: `${month}-01`, slipCreatedAt: new Date(`${month}-26`), advances });

  it("gives each month its own figure, even after later cuts", () => {
    expect(["2026-10", "2026-11", "2026-12"].map((month) => slip(month))).toEqual([
      { left: "20000.00", cut: "10000.00" }, { left: "10000.00", cut: "10000.00" }, { left: "0.00", cut: "10000.00" },
    ]);
    expect(slip("2027-01")).toBeNull();
  });

  it("adds up advances, and leaves out ones given later or never given", () => {
    const open = { ...base, amount: "5000.00", cuts: [], givenAt: new Date("2026-11-10") };
    expect(slip("2026-11", [advance, open])).toEqual({ left: "15000.00", cut: "10000.00" });
    expect(slip("2026-10", [open])).toBeNull();
    expect(slip("2026-11", [{ ...open, status: "pending" }])).toBeNull();
  });
});
