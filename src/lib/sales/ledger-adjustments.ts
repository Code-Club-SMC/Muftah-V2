import Big from "big.js";
import { z } from "zod";
import { roundMoney } from "@/lib/sales/settlement/money";

export const LEDGER_ADJUSTMENT_COUNTER_ID = "ledger_adjustment";
export const DISTRIBUTOR_ACCOUNT_COUNTER_ID = "distributor_account";
export const LEDGER_ADJUSTMENT_REASON_MAX = 500;

export type LedgerAdjustmentDirection = "debit" | "credit";
export type LedgerAdjustmentStatus = "waiting" | "approved" | "rejected" | "deleted";

export function formatAdjustmentNumber(sequence: number): string {
  if (!Number.isInteger(sequence) || sequence <= 0) {
    throw new Error("Adjustment sequence must be a positive integer");
  }
  return `ADJ-${String(sequence).padStart(4, "0")}`;
}

/** What the person types into the add or edit form. */
export const ledgerAdjustmentFieldsSchema = z.object({
  direction: z.enum(["debit", "credit"]),
  amount: z
    .number({ error: "Enter the amount in rupees, for example 500" })
    .finite("Enter the amount in rupees, for example 500")
    .gt(0, "Amount must be more than 0")
    .refine((value) => roundMoney(value) === value, "Amount can have at most two decimals"),
  adjustmentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date"),
  reason: z
    .string()
    .trim()
    .min(1, "Reason is required")
    .max(LEDGER_ADJUSTMENT_REASON_MAX, `Reason can be up to ${LEDGER_ADJUSTMENT_REASON_MAX} characters`),
});
export type LedgerAdjustmentFields = z.infer<typeof ledgerAdjustmentFieldsSchema>;

export type OpenLedgerItem = {
  kind: "invoice" | "debit_adjustment";
  id: string;
  /** Pakistan calendar day, YYYY-MM-DD. */
  day: string;
  openAmount: number;
};

export type CreditSplit = {
  cleared: Array<{ kind: OpenLedgerItem["kind"]; id: string; amount: number }>;
  /** What is left after everything owed is cleared; it stays as store credit. */
  leftover: number;
};

/**
 * Splits an approved credit over what the distributor owes, oldest day first. On the same day an
 * invoice comes before a debit adjustment, then the lower id, so the split never changes between runs.
 */
export function splitCreditOldestFirst(amount: number, items: OpenLedgerItem[]): CreditSplit {
  const total = roundMoney(amount);
  if (total <= 0) throw new Error("Credit amount must be more than 0");

  const ordered = [...items].sort(
    (a, b) =>
      a.day.localeCompare(b.day) ||
      (a.kind === b.kind ? 0 : a.kind === "invoice" ? -1 : 1) ||
      a.id.localeCompare(b.id),
  );

  let left = new Big(total);
  const cleared: CreditSplit["cleared"] = [];
  for (const item of ordered) {
    if (left.lte(0)) break;
    const open = new Big(roundMoney(item.openAmount));
    if (open.lte(0)) continue;
    const take = open.lt(left) ? open : left;
    cleared.push({ kind: item.kind, id: item.id, amount: roundMoney(take) });
    left = left.minus(take);
  }
  return { cleared, leftover: roundMoney(left) };
}

/** Account numbers for existing distributors: 1, 2, 3 in the order they were added. */
export function numberDistributorsByCreation<T extends { id: string; createdAt: Date }>(
  rows: T[],
): Array<{ id: string; accountNumber: number }> {
  return [...rows]
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id))
    .map((row, index) => ({ id: row.id, accountNumber: index + 1 }));
}
