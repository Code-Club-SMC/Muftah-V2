/** Money coming in outside a customer invoice that waits for approval before it reaches an account. */
export const INCOMING_RECEIPT_KINDS = ["by_product_sale", "supplier_return_refund", "purchase_delete_refund"] as const;
export type IncomingReceiptKind = (typeof INCOMING_RECEIPT_KINDS)[number];

export const INCOMING_RECEIPT_STATUSES = ["pending", "approved", "rejected", "cancelled"] as const;
export type IncomingReceiptStatus = (typeof INCOMING_RECEIPT_STATUSES)[number];

export const INCOMING_RECEIPT_KIND_LABELS: Record<IncomingReceiptKind, string> = {
  by_product_sale: "By-product sale",
  supplier_return_refund: "Supplier return cash back",
  purchase_delete_refund: "Refund for deleted purchase",
};

/** Ledger source written when the receipt is approved; matches what these screens wrote before approval existed. */
export const INCOMING_RECEIPT_LEDGER_SOURCE: Record<IncomingReceiptKind, string> = {
  by_product_sale: "By-Products",
  supplier_return_refund: "Supplier Refund",
  purchase_delete_refund: "Supplier Refund",
};

/** What happens if the reviewer rejects it, shown before they confirm. */
export const INCOMING_RECEIPT_REJECT_EFFECT: Record<IncomingReceiptKind, string> = {
  by_product_sale: "The sale is voided and the containers go back in hand.",
  supplier_return_refund: "The cash back is kept as supplier credit instead, to use on a later purchase.",
  purchase_delete_refund: "The amount is recorded as a purchase loss expense.",
};

/** Why this reviewer cannot decide on the receipt, or null when they can. */
export function getReceiptReviewBlock(
  receipt: { status: string; recordedById: string },
  reviewer: { id: string; isSuperAdmin: boolean },
): string | null {
  if (receipt.status !== "pending") return "This money is no longer waiting for approval.";
  if (receipt.recordedById === reviewer.id && !reviewer.isSuperAdmin) {
    return "You cannot approve or reject money you recorded yourself.";
  }
  return null;
}
