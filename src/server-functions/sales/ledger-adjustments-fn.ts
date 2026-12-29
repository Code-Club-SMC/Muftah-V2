import { createServerFn } from "@tanstack/react-start";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { distributorLedgerAdjustments } from "@/db/schemas/sales-erp-schema";
import { customers } from "@/db/schemas/sales-schema";
import { logActivityQuiet } from "@/lib/activity-logger.server";
import { formatPKRPrecise } from "@/lib/currency-format";
import { ledgerAdjustmentFieldsSchema } from "@/lib/sales/ledger-adjustments";
import {
  requireLedgerAdjustmentsManageMiddleware,
  requireSalesViewMiddleware,
} from "@/lib/middlewares";
import { getAdjustmentLedgerBalances } from "./ledger-fn";
import {
  deleteLedgerAdjustment,
  editLedgerAdjustment,
  listCustomerLedgerAdjustments,
  recordLedgerAdjustment,
  type LedgerAdjustment,
} from "./ledger-adjustments.server";

const reasonSchema = z.string().trim().min(1, "Reason is required").max(500);

export function describeLedgerAdjustment(row: LedgerAdjustment, customerName: string) {
  const side = row.direction === "debit" ? "debit" : "credit";
  return `${row.number}: ${side} of ${formatPKRPrecise(row.amount)} for ${customerName}. Reason: ${row.reason}`;
}

export function ledgerAdjustmentMetadata(row: LedgerAdjustment, extra: Record<string, unknown> = {}) {
  return {
    number: row.number,
    customerId: row.customerId,
    direction: row.direction,
    amount: row.amount,
    adjustmentDate: row.adjustmentDate,
    reason: row.reason,
    status: row.status,
    ...extra,
  };
}

async function customerName(customerId: string) {
  const customer = await db.query.customers.findFirst({
    where: eq(customers.id, customerId),
    columns: { name: true },
  });
  return customer?.name ?? "Unknown distributor";
}

function actorOf(context: { session: { user: { id: string } }; authContext: { permissions: Set<string> } }) {
  return { id: context.session.user.id, isSuperAdmin: context.authContext.permissions.has("*") };
}

/** A distributor's adjustments, except deleted ones, newest first. */
export const listCustomerLedgerAdjustmentsFn = createServerFn()
  .middleware([requireSalesViewMiddleware])
  .inputValidator(z.object({ customerId: z.string().min(1) }))
  .handler(({ data }) => listCustomerLedgerAdjustments(db, data.customerId));

export const recordLedgerAdjustmentFn = createServerFn()
  .middleware([requireLedgerAdjustmentsManageMiddleware])
  .inputValidator(
    z.object({ customerId: z.string().min(1), fields: ledgerAdjustmentFieldsSchema }),
  )
  .handler(async ({ data, context }) => {
    const row = await db.transaction((tx) =>
      recordLedgerAdjustment(tx, {
        customerId: data.customerId,
        fields: data.fields,
        actorId: context.session.user.id,
      }),
    );
    logActivityQuiet({
      module: "sales",
      action: "created",
      entityType: "ledger_adjustment",
      entityId: row.id,
      entityLabel: row.number,
      actorId: context.session.user.id,
      actorName: context.session.user.name,
      description: `Recorded ledger adjustment ${describeLedgerAdjustment(row, await customerName(row.customerId))}`,
      metadata: ledgerAdjustmentMetadata(row),
    });
    return row;
  });

export const editLedgerAdjustmentFn = createServerFn()
  .middleware([requireLedgerAdjustmentsManageMiddleware])
  .inputValidator(z.object({ adjustmentId: z.string().min(1), fields: ledgerAdjustmentFieldsSchema }))
  .handler(async ({ data, context }) => {
    const before = await db.query.distributorLedgerAdjustments.findFirst({
      where: eq(distributorLedgerAdjustments.id, data.adjustmentId),
    });
    const row = await db.transaction((tx) =>
      editLedgerAdjustment(tx, data.adjustmentId, data.fields, actorOf(context)),
    );
    logActivityQuiet({
      module: "sales",
      action: "updated",
      entityType: "ledger_adjustment",
      entityId: row.id,
      entityLabel: row.number,
      actorId: context.session.user.id,
      actorName: context.session.user.name,
      description: `Edited ledger adjustment ${describeLedgerAdjustment(row, await customerName(row.customerId))}. It is waiting for approval again.`,
      metadata: ledgerAdjustmentMetadata(row, {
        previous: before
          ? {
              direction: before.direction,
              amount: before.amount,
              adjustmentDate: before.adjustmentDate,
              reason: before.reason,
              status: before.status,
            }
          : null,
      }),
      severity: before?.status === "approved" ? "warning" : "info",
    });
    return row;
  });

export const deleteLedgerAdjustmentFn = createServerFn()
  .middleware([requireLedgerAdjustmentsManageMiddleware])
  .inputValidator(z.object({ adjustmentId: z.string().min(1), reason: reasonSchema }))
  .handler(async ({ data, context }) => {
    const row = await db.transaction((tx) =>
      deleteLedgerAdjustment(tx, data.adjustmentId, actorOf(context), data.reason),
    );
    logActivityQuiet({
      module: "sales",
      action: "deleted",
      entityType: "ledger_adjustment",
      entityId: row.id,
      entityLabel: row.number,
      actorId: context.session.user.id,
      actorName: context.session.user.name,
      description: `Deleted ledger adjustment ${describeLedgerAdjustment(row, await customerName(row.customerId))}. Delete reason: ${row.deleteReason}`,
      metadata: ledgerAdjustmentMetadata(row, { deleteReason: row.deleteReason }),
      severity: "warning",
    });
    return row;
  });

/** Everything the printed voucher shows. Balances only for an approved adjustment. */
export const getLedgerAdjustmentVoucherFn = createServerFn()
  .middleware([requireLedgerAdjustmentsManageMiddleware])
  .inputValidator(z.object({ adjustmentId: z.string().min(1) }))
  .handler(async ({ data }) => {
    const row = await db.query.distributorLedgerAdjustments.findFirst({
      where: eq(distributorLedgerAdjustments.id, data.adjustmentId),
      with: {
        customer: { columns: { id: true, name: true, city: true, accountNumber: true } },
        recordedBy: { columns: { id: true, name: true } },
        reviewedBy: { columns: { id: true, name: true } },
      },
    });
    if (!row) throw new Error("Ledger adjustment not found");
    const balances =
      row.status === "approved"
        ? await getAdjustmentLedgerBalances(row.customerId, row.id, row.adjustmentDate)
        : null;
    return { ...row, balances };
  });
