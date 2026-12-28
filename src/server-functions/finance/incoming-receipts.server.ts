import Big from "big.js";
import { createId } from "@paralleldrive/cuid2";
import { and, eq, sql } from "drizzle-orm";
import { expenseCategories, expenses, incomingReceipts, otherIncome, transactions, wallets } from "@/db/schemas/finance-schema";
import {
  getReceiptReviewBlock,
  INCOMING_RECEIPT_LEDGER_SOURCE,
  type IncomingReceiptKind,
} from "@/lib/finance/incoming-receipts";
import { keepSupplierRefundAsCredit, recordSupplierRefundReceived } from "@/lib/suppliers/supplier-returns.server";
import type { Tx } from "./expense-writes.server";

type Receipt = typeof incomingReceipts.$inferSelect;
export type Reviewer = { id: string; isSuperAdmin: boolean };

/** Saves money that came in as waiting for approval; no account changes until it is approved. */
export async function recordIncomingReceipt(
  tx: Tx,
  input: {
    kind: IncomingReceiptKind;
    walletId: string;
    amount: string;
    description: string;
    referenceId: string;
    recordedById: string;
  },
): Promise<Receipt> {
  if (!new Big(input.amount).gt(0)) throw new Error("Amount must be above zero");
  const [receipt] = await tx
    .insert(incomingReceipts)
    .values({ ...input, amount: new Big(input.amount).toFixed(2), status: "pending" })
    .returning();
  return receipt;
}

async function lockReceipt(tx: Tx, receiptId: string): Promise<Receipt> {
  const [receipt] = await tx.select().from(incomingReceipts).where(eq(incomingReceipts.id, receiptId)).for("update");
  if (!receipt) throw new Error("Receipt not found");
  return receipt;
}

async function lockReviewableReceipt(tx: Tx, receiptId: string, reviewer: Reviewer): Promise<Receipt> {
  const receipt = await lockReceipt(tx, receiptId);
  const block = getReceiptReviewBlock(receipt, reviewer);
  if (block) throw new Error(block);
  return receipt;
}

/** Approve: the money enters its account now and the source record learns its ledger row. */
export async function approveIncomingReceipt(tx: Tx, receiptId: string, reviewer: Reviewer): Promise<Receipt> {
  const receipt = await lockReviewableReceipt(tx, receiptId, reviewer);

  const [wallet] = await tx
    .update(wallets)
    .set({ balance: sql`${wallets.balance} + ${receipt.amount}` })
    .where(eq(wallets.id, receipt.walletId))
    .returning({ id: wallets.id });
  if (!wallet) throw new Error("Account not found");

  const transactionId = createId();
  await tx.insert(transactions).values({
    id: transactionId,
    walletId: receipt.walletId,
    type: "credit",
    amount: receipt.amount,
    source: INCOMING_RECEIPT_LEDGER_SOURCE[receipt.kind],
    referenceId: receipt.referenceId,
    description: receipt.description,
    performedById: reviewer.id,
  });

  if (receipt.kind === "by_product_sale") {
    await tx.update(otherIncome).set({ transactionId }).where(eq(otherIncome.id, receipt.referenceId));
  } else if (receipt.kind === "supplier_return_refund") {
    await recordSupplierRefundReceived(tx, receipt.referenceId, transactionId);
  }

  const [approved] = await tx
    .update(incomingReceipts)
    .set({ status: "approved", transactionId, reviewedById: reviewer.id, reviewedAt: new Date(), reviewNote: null })
    .where(eq(incomingReceipts.id, receipt.id))
    .returning();
  return approved;
}

/** Reject: no money enters the account; the source record is settled another way. */
export async function rejectIncomingReceipt(
  tx: Tx,
  receiptId: string,
  reviewer: Reviewer,
  reason: string,
): Promise<Receipt> {
  const note = reason.trim();
  if (note.length < 3) throw new Error("Please give a reason");
  const receipt = await lockReviewableReceipt(tx, receiptId, reviewer);

  if (receipt.kind === "by_product_sale") {
    // The containers go back in hand.
    await tx
      .update(otherIncome)
      .set({ voidedAt: new Date(), voidedById: reviewer.id, voidReason: `Rejected: ${note}` })
      .where(eq(otherIncome.id, receipt.referenceId));
  } else if (receipt.kind === "supplier_return_refund") {
    await keepSupplierRefundAsCredit(tx, receipt.referenceId, reviewer.id, note);
  } else {
    // The purchase is gone and the money never came back: it is a loss, like an unrefunded part.
    const category = await tx.query.expenseCategories.findFirst({
      where: eq(expenseCategories.slug, "supplier-purchase"),
      columns: { id: true },
    });
    if (!category) throw new Error("Supplier Purchase expense category is missing");
    await tx.insert(expenses).values({
      id: createId(),
      description: `Supplier refund not received: ${receipt.description}`,
      category: "Supplier Purchase",
      categoryId: category.id,
      amount: receipt.amount,
      walletId: receipt.walletId,
      performedById: reviewer.id,
      remarks: note,
    });
  }

  const [rejected] = await tx
    .update(incomingReceipts)
    .set({ status: "rejected", reviewedById: reviewer.id, reviewedAt: new Date(), reviewNote: note })
    .where(eq(incomingReceipts.id, receipt.id))
    .returning();
  return rejected;
}

/**
 * The record behind a waiting receipt was voided before anyone decided: the receipt is withdrawn.
 * Returns the receipt as it was, so the caller knows whether money had already come in.
 */
export async function withdrawIncomingReceipt(
  tx: Tx,
  kind: IncomingReceiptKind,
  referenceId: string,
  actorId: string,
  reason: string,
): Promise<Receipt | null> {
  const [receipt] = await tx
    .select()
    .from(incomingReceipts)
    .where(and(eq(incomingReceipts.kind, kind), eq(incomingReceipts.referenceId, referenceId)))
    .for("update");
  if (!receipt) return null;
  if (receipt.status === "pending") {
    await tx
      .update(incomingReceipts)
      .set({ status: "cancelled", reviewedById: actorId, reviewedAt: new Date(), reviewNote: reason })
      .where(eq(incomingReceipts.id, receipt.id));
  }
  return receipt;
}
