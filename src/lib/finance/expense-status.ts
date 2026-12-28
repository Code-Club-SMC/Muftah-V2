/** Where an expense stands in approval. Only "approved" expenses move money and count in totals. */
export const EXPENSE_STATUSES = ["pending", "approved", "rejected"] as const;

export type ExpenseStatus = (typeof EXPENSE_STATUSES)[number];

export const EXPENSE_STATUS_LABELS: Record<ExpenseStatus, string> = {
  pending: "Waiting for approval",
  approved: "Approved",
  rejected: "Rejected",
};

/** Why the reviewer cannot approve or reject this expense, or null when they can. */
export function getExpenseReviewBlock(
  expense: { status: string; voidedAt: Date | string | null; performedById: string },
  reviewer: { id: string; isSuperAdmin: boolean },
): string | null {
  if (expense.voidedAt) return "This expense has been voided.";
  if (expense.status !== "pending") return "This expense is no longer waiting for approval.";
  if (expense.performedById === reviewer.id && !reviewer.isSuperAdmin) {
    return "You cannot approve or reject an expense you recorded yourself.";
  }
  return null;
}
