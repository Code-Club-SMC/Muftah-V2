import { createServerFn } from "@tanstack/react-start";
import { count, desc, eq, ne } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { incomingReceipts } from "@/db/schemas/finance-schema";
import { logActivityQuiet } from "@/lib/activity-logger.server";
import { INCOMING_RECEIPT_KIND_LABELS } from "@/lib/finance/incoming-receipts";
import { requirePaymentVerificationMiddleware } from "@/lib/middlewares";
import { approveIncomingReceipt, rejectIncomingReceipt } from "./incoming-receipts.server";

/** By-product sales and supplier refunds, waiting or already decided. */
export const getIncomingReceiptsFn = createServerFn()
  .middleware([requirePaymentVerificationMiddleware])
  .inputValidator(
    z.object({
      view: z.enum(["pending", "history"]).default("pending"),
      page: z.number().int().positive().default(1),
      limit: z.number().int().min(1).max(100).default(25),
    }),
  )
  .handler(async ({ data }) => {
    const where =
      data.view === "pending"
        ? eq(incomingReceipts.status, "pending")
        : ne(incomingReceipts.status, "pending");
    const [rows, [{ value: total }]] = await Promise.all([
      db.query.incomingReceipts.findMany({
        where,
        with: {
          wallet: { columns: { id: true, name: true, type: true } },
          recordedBy: { columns: { id: true, name: true } },
          reviewedBy: { columns: { id: true, name: true } },
        },
        orderBy: [desc(incomingReceipts.createdAt), desc(incomingReceipts.id)],
        limit: data.limit,
        offset: (data.page - 1) * data.limit,
      }),
      db.select({ value: count() }).from(incomingReceipts).where(where),
    ]);
    return { data: rows, total: Number(total), pageCount: Math.max(1, Math.ceil(Number(total) / data.limit)) };
  });

export const approveIncomingReceiptFn = createServerFn()
  .middleware([requirePaymentVerificationMiddleware])
  .inputValidator(z.object({ receiptId: z.string().min(1) }))
  .handler(async ({ data, context }) => {
    const reviewer = { id: context.session.user.id, isSuperAdmin: context.authContext.permissions.has("*") };
    const receipt = await db.transaction((tx) => approveIncomingReceipt(tx, data.receiptId, reviewer));
    logActivityQuiet({
      module: "finance",
      action: "confirmed",
      entityType: "incoming_receipt",
      entityId: receipt.id,
      actorId: context.authContext.session.user.id,
      actorName: context.authContext.session.user.name,
      description: `Approved ${INCOMING_RECEIPT_KIND_LABELS[receipt.kind].toLowerCase()} of PKR ${receipt.amount}`,
    });
    return receipt;
  });

export const rejectIncomingReceiptFn = createServerFn()
  .middleware([requirePaymentVerificationMiddleware])
  .inputValidator(
    z.object({
      receiptId: z.string().min(1),
      reason: z.string().trim().min(3, "Please give a reason").max(500),
    }),
  )
  .handler(async ({ data, context }) => {
    const reviewer = { id: context.session.user.id, isSuperAdmin: context.authContext.permissions.has("*") };
    const receipt = await db.transaction((tx) => rejectIncomingReceipt(tx, data.receiptId, reviewer, data.reason));
    logActivityQuiet({
      module: "finance",
      action: "updated",
      entityType: "incoming_receipt",
      entityId: receipt.id,
      actorId: context.authContext.session.user.id,
      actorName: context.authContext.session.user.name,
      description: `Rejected ${INCOMING_RECEIPT_KIND_LABELS[receipt.kind].toLowerCase()} of PKR ${receipt.amount}: ${data.reason}`,
    });
    return receipt;
  });
