import { describe, expect, it } from "vitest";
import {
  formatAdjustmentNumber,
  ledgerAdjustmentFieldsSchema,
  numberDistributorsByCreation,
  splitCreditOldestFirst,
  type OpenLedgerItem,
} from "./ledger-adjustments";

const invoice = (id: string, day: string, openAmount: number): OpenLedgerItem => ({ kind: "invoice", id, day, openAmount });
const debit = (id: string, day: string, openAmount: number): OpenLedgerItem => ({ kind: "debit_adjustment", id, day, openAmount });

describe("adjustment numbers", () => {
  it("pads to four digits and keeps growing past them", () => {
    expect(formatAdjustmentNumber(1)).toBe("ADJ-0001");
    expect(formatAdjustmentNumber(12345)).toBe("ADJ-12345");
    expect(() => formatAdjustmentNumber(0)).toThrow();
  });
});

describe("adjustment form fields", () => {
  const valid = { direction: "debit", amount: 1500.5, adjustmentDate: "2026-12-01", reason: "Old balance" };
  it("accepts a valid entry and trims the reason", () => {
    expect(ledgerAdjustmentFieldsSchema.parse({ ...valid, reason: "  Old balance " }).reason).toBe("Old balance");
  });
  it("refuses zero, three decimals, a blank reason and a reason over 500 characters", () => {
    expect(ledgerAdjustmentFieldsSchema.safeParse({ ...valid, amount: 0 }).success).toBe(false);
    expect(ledgerAdjustmentFieldsSchema.safeParse({ ...valid, amount: 1.005 }).success).toBe(false);
    expect(ledgerAdjustmentFieldsSchema.safeParse({ ...valid, reason: "   " }).success).toBe(false);
    expect(ledgerAdjustmentFieldsSchema.safeParse({ ...valid, reason: "x".repeat(501) }).success).toBe(false);
  });
});

describe("splitting a credit oldest first", () => {
  it("clears INV-10, then ADJ-0001, and leaves Rs 2,000 as store credit", () => {
    const split = splitCreditOldestFirst(10_000, [debit("adj-1", "2026-12-05", 5_000), invoice("inv-10", "2026-12-01", 3_000)]);
    expect(split).toEqual({
      cleared: [
        { kind: "invoice", id: "inv-10", amount: 3_000 },
        { kind: "debit_adjustment", id: "adj-1", amount: 5_000 },
      ],
      leftover: 2_000,
    });
  });

  it("stops part way through an item when the credit runs out", () => {
    const split = splitCreditOldestFirst(4_000, [invoice("inv-10", "2026-12-01", 3_000), debit("adj-1", "2026-12-05", 5_000)]);
    expect(split.cleared).toEqual([
      { kind: "invoice", id: "inv-10", amount: 3_000 },
      { kind: "debit_adjustment", id: "adj-1", amount: 1_000 },
    ]);
    expect(split.leftover).toBe(0);
  });

  it("puts an invoice before a debit adjustment on the same day", () => {
    const split = splitCreditOldestFirst(100, [debit("a", "2026-12-01", 100), invoice("z", "2026-12-01", 100)]);
    expect(split.cleared).toEqual([{ kind: "invoice", id: "z", amount: 100 }]);
  });

  it("keeps it all as store credit when nothing is owed, and skips items with nothing open", () => {
    expect(splitCreditOldestFirst(250.75, [])).toEqual({ cleared: [], leftover: 250.75 });
    expect(splitCreditOldestFirst(50, [invoice("i", "2026-01-01", 0)])).toEqual({ cleared: [], leftover: 50 });
  });

  it("works in paisa without float drift", () => {
    const split = splitCreditOldestFirst(0.3, [invoice("a", "2026-01-01", 0.1), invoice("b", "2026-01-02", 0.2)]);
    expect(split).toEqual({ cleared: [{ kind: "invoice", id: "a", amount: 0.1 }, { kind: "invoice", id: "b", amount: 0.2 }], leftover: 0 });
  });
});

describe("account numbers for existing distributors", () => {
  it("numbers them 1, 2, 3 in the order they were added", () => {
    const rows = [
      { id: "c", createdAt: new Date("2026-03-01") },
      { id: "a", createdAt: new Date("2026-01-01") },
      { id: "b", createdAt: new Date("2026-01-01") },
    ];
    expect(numberDistributorsByCreation(rows)).toEqual([
      { id: "a", accountNumber: 1 },
      { id: "b", accountNumber: 2 },
      { id: "c", accountNumber: 3 },
    ]);
  });
});
