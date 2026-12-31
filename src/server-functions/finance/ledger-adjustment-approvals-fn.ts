import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { db } from "@/db";
import { logActivityQuiet } from "@/lib/activity-logger.server";
import { requirePaymentVerificationMiddleware } from "@/lib/middlewares";
import {
  approveLedgerAdjustment,
  listWaitingLedgerAdjustments,
  rejectLedgerAdjustment,
} from "@/server-functions/sales/ledger-adjustments.server";
import {
  describeLedgerAdjustment,
  ledgerAdjustmentMetadata,
} from "@/server-functions/sales/ledger-adjustments-fn";

function reviewerOf(context: { session: { user: { id: string } }; authContext: { permissions: Set<string> } }) {
  return { id: context.session.user.id, isSuperAdmin: context.authContext.permissions.has("*") };
}

async function customerNameOf(customerId: string) {
  const customer = await db.query.customers.findFirst({
    where: (table, { eq }) => eq(table.id, customerId),
    columns: { name: true },
  });
  return customer?.name ?? "Unknown distributor";
}

/** Ledger adjustments waiting for approval, oldest first, for Income Approvals. */
export const listWaitingLedgerAdjustmentsFn = createServerFn()
  .middleware([requirePaymentVerificationMiddleware])
  .handler(() => listWaitingLedgerAdjustments(db));

export const approveLedgerAdjustmentFn = createServerFn()
  .middleware([requirePaymentVerificationMiddleware])
  .inputValidator(z.object({ adjustmentId: z.string().min(1) }))
  .handler(async ({ data, context }) => {
    const row = await db.transaction((tx) => approveLedgerAdjustment(tx, data.adjustmentId, reviewerOf(context)));
    logActivityQuiet({
      module: "finance",
      action: "approved",
      entityType: "ledger_adjustment",
      entityId: row.id,
      entityLabel: row.number,
      actorId: context.session.user.id,
      actorName: context.session.user.name,
      description: `Approved ledger adjustment ${describeLedgerAdjustment(row, await customerNameOf(row.customerId))}`,
      metadata: ledgerAdjustmentMetadata(row),
    });
    return row;
  });

export const rejectLedgerAdjustmentFn = createServerFn()
  .middleware([requirePaymentVerificationMiddleware])
  .inputValidator(
    z.object({
      adjustmentId: z.string().min(1),
      reason: z.string().trim().min(1, "Rejection reason is required").max(500),
    }),
  )
  .handler(async ({ data, context }) => {
    const row = await db.transaction((tx) =>
      rejectLedgerAdjustment(tx, data.adjustmentId, reviewerOf(context), data.reason),
    );
    logActivityQuiet({
      module: "finance",
      action: "rejected",
      entityType: "ledger_adjustment",
      entityId: row.id,
      entityLabel: row.number,
      actorId: context.session.user.id,
      actorName: context.session.user.name,
      description: `Rejected ledger adjustment ${describeLedgerAdjustment(row, await customerNameOf(row.customerId))}. Rejection reason: ${row.rejectionReason}`,
      metadata: ledgerAdjustmentMetadata(row, { rejectionReason: row.rejectionReason }),
    });
    return row;
  });
