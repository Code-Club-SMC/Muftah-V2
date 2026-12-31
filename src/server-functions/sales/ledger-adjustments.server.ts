import Big from "big.js";
import { and, eq, gt, inArray, like, ne, sql } from "drizzle-orm";
import {
  creditNoteCounters,
  customerCreditLots,
  customerCreditPaymentAllocations,
  distributorLedgerAdjustmentAllocations,
  distributorLedgerAdjustments,
  distributorLedgerAdjustmentVersions,
  payments,
} from "@/db/schemas/sales-erp-schema";
import { customers, invoices } from "@/db/schemas/sales-schema";
import { toPKTDate } from "@/lib/attendance/time";
import {
  formatAdjustmentNumber,
  LEDGER_ADJUSTMENT_COUNTER_ID,
  ledgerAdjustmentFieldsSchema,
  splitCreditOldestFirst,
  type LedgerAdjustmentFields,
  type OpenLedgerItem,
} from "@/lib/sales/ledger-adjustments";
import { moneyString, roundMoney } from "@/lib/sales/settlement/money";
import { issueLedgerAdjustmentCredit, voidLedgerAdjustmentCredit } from "./customer-credit-service";
import {
  LEDGER_ADJUSTMENT_PAYMENT_PREFIX,
  reverseConfirmedPayment,
  settleInvoiceFromLedgerAdjustment,
  type SalesTransaction,
} from "./settlement-service";

type Tx = SalesTransaction;
export type LedgerAdjustment = typeof distributorLedgerAdjustments.$inferSelect;
export type AdjustmentActor = { id: string; isSuperAdmin: boolean };

function cleanReason(reason: string, label: string): string {
  const cleaned = reason?.trim();
  if (!cleaned) throw new Error(`${label} is required`);
  if (cleaned.length > 500) throw new Error(`${label} can be up to 500 characters`);
  return cleaned;
}

function snapshot(row: LedgerAdjustment) {
  return {
    direction: row.direction,
    amount: row.amount,
    adjustmentDate: row.adjustmentDate,
    reason: row.reason,
    status: row.status,
    openAmount: row.openAmount,
  };
}

/** Pakistan midnight of the adjustment's day: the date its store-credit payments carry. */
function adjustmentDayStart(day: string): Date {
  return new Date(`${day}T00:00:00+05:00`);
}

async function nextAdjustmentNumber(tx: Tx): Promise<string> {
  await tx
    .insert(creditNoteCounters)
    .values({ id: LEDGER_ADJUSTMENT_COUNTER_ID, lastNumber: 0 })
    .onConflictDoNothing();
  const [counter] = await tx
    .update(creditNoteCounters)
    .set({ lastNumber: sql`${creditNoteCounters.lastNumber} + 1`, updatedAt: new Date() })
    .where(eq(creditNoteCounters.id, LEDGER_ADJUSTMENT_COUNTER_ID))
    .returning({ lastNumber: creditNoteCounters.lastNumber });
  return formatAdjustmentNumber(counter.lastNumber);
}

async function writeVersion(
  tx: Tx,
  adjustmentId: string,
  action: "recorded" | "edited" | "approved" | "rejected" | "deleted",
  oldRow: LedgerAdjustment | null,
  newRow: LedgerAdjustment,
  actorId: string,
) {
  await tx.insert(distributorLedgerAdjustmentVersions).values({
    adjustmentId,
    action,
    oldValues: oldRow ? snapshot(oldRow) : null,
    newValues: snapshot(newRow),
    changedById: actorId,
  });
}

async function lockAdjustment(tx: Tx, id: string): Promise<LedgerAdjustment> {
  const [row] = await tx
    .select()
    .from(distributorLedgerAdjustments)
    .where(eq(distributorLedgerAdjustments.id, id))
    .for("update");
  if (!row) throw new Error("Ledger adjustment not found");
  return row;
}

async function lockDistributor(tx: Tx, customerId: string) {
  const [customer] = await tx
    .select({ id: customers.id, customerType: customers.customerType })
    .from(customers)
    .where(eq(customers.id, customerId))
    .for("update");
  if (!customer) throw new Error("Customer not found");
  if (customer.customerType !== "distributor") {
    throw new Error("Ledger adjustments are for distributors only");
  }
  return customer;
}

async function addToCustomerOutstanding(tx: Tx, customerId: string, delta: number) {
  if (delta === 0) return;
  await tx
    .update(customers)
    .set({ outstandingAmount: sql`${customers.outstandingAmount} + ${moneyString(delta)}` })
    .where(eq(customers.id, customerId));
}

/** Nobody approves or rejects an adjustment they recorded or last edited, except a super admin. */
function assertNotOwnAdjustment(row: LedgerAdjustment, actor: AdjustmentActor) {
  if (actor.isSuperAdmin) return;
  if (row.recordedById === actor.id || row.lastEditedById === actor.id) {
    throw new Error("You cannot approve or reject an adjustment you recorded yourself.");
  }
}

/** What the distributor owes right now: invoice balances not already waiting on a payment, and open debits. */
async function loadOpenItems(tx: Tx, customerId: string): Promise<OpenLedgerItem[]> {
  const invoiceRows = await tx
    .select({ id: invoices.id, date: invoices.date, outstandingAmount: invoices.outstandingAmount })
    .from(invoices)
    .where(
      and(
        eq(invoices.customerId, customerId),
        eq(invoices.status, "saved"),
        gt(invoices.outstandingAmount, "0"),
      ),
    );
  const pendingRows = invoiceRows.length
    ? await tx
        .select({ invoiceId: payments.invoiceId, total: sql<string>`sum(${payments.amount})` })
        .from(payments)
        .where(
          and(
            inArray(
              payments.invoiceId,
              invoiceRows.map((row) => row.id),
            ),
            eq(payments.status, "pending"),
          ),
        )
        .groupBy(payments.invoiceId)
    : [];
  const pending = new Map(pendingRows.map((row) => [row.invoiceId, roundMoney(row.total ?? 0)]));

  const debitRows = await tx
    .select()
    .from(distributorLedgerAdjustments)
    .where(
      and(
        eq(distributorLedgerAdjustments.customerId, customerId),
        eq(distributorLedgerAdjustments.direction, "debit"),
        eq(distributorLedgerAdjustments.status, "approved"),
        gt(distributorLedgerAdjustments.openAmount, "0"),
      ),
    )
    .for("update");

  return [
    ...invoiceRows.map((row) => ({
      kind: "invoice" as const,
      id: row.id,
      day: toPKTDate(row.date),
      openAmount: roundMoney(new Big(row.outstandingAmount).minus(pending.get(row.id) ?? 0)),
    })),
    ...debitRows.map((row) => ({
      kind: "debit_adjustment" as const,
      id: row.id,
      day: row.adjustmentDate,
      openAmount: roundMoney(row.openAmount),
    })),
  ];
}

/** Rules 9 to 16: what an approved adjustment does. Returns the columns to store on it. */
async function applyAdjustment(
  tx: Tx,
  row: LedgerAdjustment,
  actor: AdjustmentActor,
): Promise<{ openAmount: string; creditLotId: string | null }> {
  const amount = roundMoney(row.amount);
  if (row.direction === "debit") {
    await addToCustomerOutstanding(tx, row.customerId, amount);
    return { openAmount: moneyString(amount), creditLotId: null };
  }

  const split = splitCreditOldestFirst(amount, await loadOpenItems(tx, row.customerId));
  const invoiceParts = split.cleared.filter((part) => part.kind === "invoice");
  const debitParts = split.cleared.filter((part) => part.kind === "debit_adjustment");
  const storeCredit = roundMoney(
    invoiceParts.reduce((sum, part) => sum.plus(part.amount), new Big(split.leftover)),
  );

  let creditLotId: string | null = null;
  if (storeCredit > 0) {
    ({ lotId: creditLotId } = await issueLedgerAdjustmentCredit(tx, {
      customerId: row.customerId,
      adjustmentNumber: row.number,
      amount: storeCredit,
      performedById: actor.id,
    }));
  }

  for (const part of invoiceParts) {
    await settleInvoiceFromLedgerAdjustment(tx, {
      invoiceId: part.id,
      adjustmentId: row.id,
      adjustmentNumber: row.number,
      creditLotId: creditLotId!,
      amount: part.amount,
      paymentDate: adjustmentDayStart(row.adjustmentDate),
      recordedById: row.lastEditedById ?? row.recordedById,
      approverId: actor.id,
      approverIsSuperAdmin: actor.isSuperAdmin,
    });
  }

  for (const part of debitParts) {
    await tx.insert(distributorLedgerAdjustmentAllocations).values({
      creditAdjustmentId: row.id,
      debitAdjustmentId: part.id,
      amount: moneyString(part.amount),
    });
    await tx
      .update(distributorLedgerAdjustments)
      .set({ openAmount: sql`${distributorLedgerAdjustments.openAmount} - ${moneyString(part.amount)}` })
      .where(eq(distributorLedgerAdjustments.id, part.id));
    await addToCustomerOutstanding(tx, row.customerId, -part.amount);
  }

  return { openAmount: "0.00", creditLotId };
}

/** Rule 23 and the refusals of rule 22: takes back everything an approved adjustment did. */
async function undoAdjustment(tx: Tx, row: LedgerAdjustment, actor: AdjustmentActor, reason: string) {
  if (row.direction === "debit") {
    const clearedBy = await tx
      .select({ number: distributorLedgerAdjustments.number })
      .from(distributorLedgerAdjustmentAllocations)
      .innerJoin(
        distributorLedgerAdjustments,
        eq(distributorLedgerAdjustments.id, distributorLedgerAdjustmentAllocations.creditAdjustmentId),
      )
      .where(
        and(
          eq(distributorLedgerAdjustmentAllocations.debitAdjustmentId, row.id),
          eq(distributorLedgerAdjustmentAllocations.status, "active"),
        ),
      );
    if (clearedBy.length > 0) {
      const numbers = [...new Set(clearedBy.map((item) => item.number))].join(", ");
      throw new Error(`${numbers} has cleared part of ${row.number}. Undo that credit adjustment first.`);
    }
    await addToCustomerOutstanding(tx, row.customerId, -roundMoney(row.openAmount));
    return;
  }

  if (row.creditLotId) {
    const [lot] = await tx
      .select()
      .from(customerCreditLots)
      .where(eq(customerCreditLots.id, row.creditLotId))
      .for("update");
    if (lot && !lot.voidedAt) {
      if (roundMoney(lot.refundedAmount) > 0) {
        throw new Error(
          `Store credit ${lot.creditNoteNumber} from ${row.number} has been refunded. Undo the refund first.`,
        );
      }
      const ownPrefix = `${LEDGER_ADJUSTMENT_PAYMENT_PREFIX}${row.id}:`;
      const usedElsewhere = await tx
        .select({ invoiceNumber: invoices.invoiceNumber })
        .from(customerCreditPaymentAllocations)
        .innerJoin(payments, eq(payments.id, customerCreditPaymentAllocations.paymentId))
        .innerJoin(invoices, eq(invoices.id, payments.invoiceId))
        .where(
          and(
            eq(customerCreditPaymentAllocations.creditLotId, lot.id),
            eq(customerCreditPaymentAllocations.status, "active"),
            sql`coalesce(${payments.sourceRecordId}, '') not like ${`${ownPrefix}%`}`,
          ),
        );
      if (usedElsewhere.length > 0) {
        const numbers = [...new Set(usedElsewhere.map((item) => item.invoiceNumber))].join(", ");
        throw new Error(
          `Store credit ${lot.creditNoteNumber} from ${row.number} has been used on invoice ${numbers}. Undo that payment first.`,
        );
      }

      const ownPayments = await tx
        .select({ id: payments.id })
        .from(payments)
        .where(and(like(payments.sourceRecordId, `${ownPrefix}%`), eq(payments.status, "confirmed")));
      for (const payment of ownPayments) {
        await reverseConfirmedPayment(tx, {
          paymentId: payment.id,
          actorId: actor.id,
          effectiveDate: new Date(),
          reason: `Ledger adjustment ${row.number} undone: ${reason}`,
          fromLedgerAdjustment: true,
        });
      }
      await voidLedgerAdjustmentCredit(tx, {
        lotId: lot.id,
        adjustmentNumber: row.number,
        performedById: actor.id,
        reason,
      });
    }
  }

  const allocations = await tx
    .select()
    .from(distributorLedgerAdjustmentAllocations)
    .where(
      and(
        eq(distributorLedgerAdjustmentAllocations.creditAdjustmentId, row.id),
        eq(distributorLedgerAdjustmentAllocations.status, "active"),
      ),
    )
    .for("update");
  for (const allocation of allocations) {
    await tx
      .update(distributorLedgerAdjustmentAllocations)
      .set({ status: "reversed", reversedAt: new Date() })
      .where(eq(distributorLedgerAdjustmentAllocations.id, allocation.id));
    await tx
      .update(distributorLedgerAdjustments)
      .set({ openAmount: sql`${distributorLedgerAdjustments.openAmount} + ${allocation.amount}` })
      .where(eq(distributorLedgerAdjustments.id, allocation.debitAdjustmentId));
    await addToCustomerOutstanding(tx, row.customerId, roundMoney(allocation.amount));
  }
}

export async function recordLedgerAdjustment(
  tx: Tx,
  input: { customerId: string; fields: LedgerAdjustmentFields; actorId: string },
): Promise<LedgerAdjustment> {
  const fields = ledgerAdjustmentFieldsSchema.parse(input.fields);
  await lockDistributor(tx, input.customerId);
  const number = await nextAdjustmentNumber(tx);
  const [row] = await tx
    .insert(distributorLedgerAdjustments)
    .values({
      number,
      customerId: input.customerId,
      direction: fields.direction,
      amount: moneyString(fields.amount),
      adjustmentDate: fields.adjustmentDate,
      reason: fields.reason,
      recordedById: input.actorId,
    })
    .returning();
  await writeVersion(tx, row.id, "recorded", null, row, input.actorId);
  return row;
}

export async function approveLedgerAdjustment(
  tx: Tx,
  id: string,
  actor: AdjustmentActor,
): Promise<LedgerAdjustment> {
  const before = await lockAdjustment(tx, id);
  if (before.status !== "waiting") throw new Error(`${before.number} is no longer waiting for approval`);
  assertNotOwnAdjustment(before, actor);
  await lockDistributor(tx, before.customerId);

  const applied = await applyAdjustment(tx, before, actor);
  const [after] = await tx
    .update(distributorLedgerAdjustments)
    .set({
      status: "approved",
      reviewedById: actor.id,
      reviewedAt: new Date(),
      openAmount: applied.openAmount,
      creditLotId: applied.creditLotId,
    })
    .where(eq(distributorLedgerAdjustments.id, id))
    .returning();
  await writeVersion(tx, id, "approved", before, after, actor.id);
  return after;
}

export async function rejectLedgerAdjustment(
  tx: Tx,
  id: string,
  actor: AdjustmentActor,
  reason: string,
): Promise<LedgerAdjustment> {
  const rejectionReason = cleanReason(reason, "Rejection reason");
  const before = await lockAdjustment(tx, id);
  if (before.status !== "waiting") throw new Error(`${before.number} is no longer waiting for approval`);
  assertNotOwnAdjustment(before, actor);
  const [after] = await tx
    .update(distributorLedgerAdjustments)
    .set({ status: "rejected", reviewedById: actor.id, reviewedAt: new Date(), rejectionReason })
    .where(eq(distributorLedgerAdjustments.id, id))
    .returning();
  await writeVersion(tx, id, "rejected", before, after, actor.id);
  return after;
}

/** Rules 17 to 19: any edit undoes what the adjustment did and sends it back for approval. */
export async function editLedgerAdjustment(
  tx: Tx,
  id: string,
  fields: LedgerAdjustmentFields,
  actor: AdjustmentActor,
): Promise<LedgerAdjustment> {
  const next = ledgerAdjustmentFieldsSchema.parse(fields);
  const before = await lockAdjustment(tx, id);
  if (before.status === "deleted") throw new Error(`${before.number} has been deleted`);
  await lockDistributor(tx, before.customerId);
  if (before.status === "approved") await undoAdjustment(tx, before, actor, "Edited");

  const [after] = await tx
    .update(distributorLedgerAdjustments)
    .set({
      direction: next.direction,
      amount: moneyString(next.amount),
      adjustmentDate: next.adjustmentDate,
      reason: next.reason,
      status: "waiting",
      openAmount: "0.00",
      reviewedById: null,
      reviewedAt: null,
      rejectionReason: null,
      lastEditedById: actor.id,
      lastEditedAt: new Date(),
    })
    .where(eq(distributorLedgerAdjustments.id, id))
    .returning();
  await writeVersion(tx, id, "edited", before, after, actor.id);
  return after;
}

/** Rule 21: undoes what it did and marks it deleted. The row and its history stay. */
export async function deleteLedgerAdjustment(
  tx: Tx,
  id: string,
  actor: AdjustmentActor,
  reason: string,
): Promise<LedgerAdjustment> {
  const deleteReason = cleanReason(reason, "Delete reason");
  const before = await lockAdjustment(tx, id);
  if (before.status === "deleted") throw new Error(`${before.number} has already been deleted`);
  await lockDistributor(tx, before.customerId);
  if (before.status === "approved") await undoAdjustment(tx, before, actor, deleteReason);

  const [after] = await tx
    .update(distributorLedgerAdjustments)
    .set({
      status: "deleted",
      openAmount: "0.00",
      deletedById: actor.id,
      deletedAt: new Date(),
      deleteReason,
    })
    .where(eq(distributorLedgerAdjustments.id, id))
    .returning();
  await writeVersion(tx, id, "deleted", before, after, actor.id);
  return after;
}

/** Adjustments waiting for approval, oldest first, for Income Approvals. */
export async function listWaitingLedgerAdjustments(tx: Pick<Tx, "query">) {
  return tx.query.distributorLedgerAdjustments.findMany({
    where: eq(distributorLedgerAdjustments.status, "waiting"),
    with: {
      customer: { columns: { id: true, name: true, accountNumber: true } },
      recordedBy: { columns: { id: true, name: true } },
    },
    orderBy: (table, { asc }) => [asc(table.recordedAt), asc(table.id)],
  });
}

/** A distributor's adjustments that are not deleted, newest first. */
export async function listCustomerLedgerAdjustments(tx: Pick<Tx, "query">, customerId: string) {
  return tx.query.distributorLedgerAdjustments.findMany({
    where: and(
      eq(distributorLedgerAdjustments.customerId, customerId),
      ne(distributorLedgerAdjustments.status, "deleted"),
    ),
    with: {
      recordedBy: { columns: { id: true, name: true } },
      reviewedBy: { columns: { id: true, name: true } },
    },
    orderBy: (table, { desc }) => [desc(table.adjustmentDate), desc(table.recordedAt)],
  });
}
