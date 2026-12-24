import { createServerFn } from "@tanstack/react-start";
import { and, count, eq } from "drizzle-orm";
import { z } from "zod";
import { db, systemActivityLog } from "@/db";
import {
  customers,
  distributorDiscountGroupMembers,
  distributorDiscountGroups,
  distributorRateGroupMembers,
  distributorRateGroups,
  invoices,
} from "@/db/schemas/sales-schema";
import {
  customerCreditLots,
  customerCreditMovements,
  customerRefunds,
  entityRecipeRates,
  payments,
  priceChangeLog,
  salesReturns,
  slipRecords,
} from "@/db/schemas/sales-erp-schema";
import { getClientIp } from "@/lib/activity-logger.server";
import { requireSalesManageMiddleware } from "@/lib/middlewares";
import { describeDistributorHistory } from "@/lib/sales/distributor-history";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function historyOf(tx: Tx, customerId: string) {
  const tally = async (table: any) => {
    const [row] = await tx.select({ n: count() }).from(table).where(eq(table.customerId, customerId));
    return Number(row?.n ?? 0);
  };
  const creditLots = await tally(customerCreditLots);
  const creditMoves = await tally(customerCreditMovements);
  return {
    invoices: await tally(invoices),
    payments: await tally(payments),
    returns: await tally(salesReturns),
    slips: await tally(slipRecords),
    storeCredit: creditLots + creditMoves,
    refunds: await tally(customerRefunds),
  };
}

/**
 * Delete a distributor who was never traded with. Anyone with invoices, payments,
 * returns, slips, store credit or refunds is refused, so no history is lost.
 * The reason is kept in the activity log, written in the same transaction.
 */
export const deleteDistributorFn = createServerFn({ method: "POST" })
  .middleware([requireSalesManageMiddleware])
  .inputValidator((input: any) =>
    z.object({
      id: z.string().min(1),
      reason: z.string().trim().min(3, "Give a reason for deleting this distributor."),
    }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const user = context.authContext.session.user;
    return db.transaction(async (tx) => {
      const [distributor] = await tx
        .select()
        .from(customers)
        .where(and(eq(customers.id, data.id), eq(customers.customerType, "distributor")))
        .for("update");
      if (!distributor) throw new Error("Distributor not found.");

      const blocked = describeDistributorHistory(await historyOf(tx, distributor.id));
      if (blocked) {
        throw new Error(`${distributor.name} can't be deleted. ${blocked}.`);
      }

      const groups = await tx
        .select({ name: distributorRateGroups.name })
        .from(distributorRateGroupMembers)
        .innerJoin(distributorRateGroups, eq(distributorRateGroups.id, distributorRateGroupMembers.groupId))
        .where(eq(distributorRateGroupMembers.customerId, distributor.id));
      const discountGroups = await tx
        .select({ name: distributorDiscountGroups.name })
        .from(distributorDiscountGroupMembers)
        .innerJoin(distributorDiscountGroups, eq(distributorDiscountGroups.id, distributorDiscountGroupMembers.groupId))
        .where(eq(distributorDiscountGroupMembers.customerId, distributor.id));

      // Saved rates carry no foreign key, so remove them by hand. Discount rules go with
      // the customer row. Pricing notes can only be left from invoices already deleted.
      await tx.delete(entityRecipeRates).where(and(
        eq(entityRecipeRates.entityType, "distributor"),
        eq(entityRecipeRates.entityId, distributor.id),
      ));
      await tx.delete(priceChangeLog).where(eq(priceChangeLog.customerId, distributor.id));
      await tx.delete(customers).where(eq(customers.id, distributor.id));

      await tx.insert(systemActivityLog).values({
        module: "sales",
        action: "deleted",
        entityType: "customer",
        entityId: distributor.id,
        entityLabel: distributor.name,
        actorId: user.id,
        actorName: user.name,
        description: `Deleted distributor ${distributor.name}. Reason: ${data.reason}`,
        metadata: {
          reason: data.reason,
          name: distributor.name,
          mobileNumber: distributor.mobileNumber,
          city: distributor.city,
          address: distributor.address,
          rateGroups: groups.map((group) => group.name),
          discountGroups: discountGroups.map((group) => group.name),
        },
        ipAddress: getClientIp(),
        severity: "warning",
      });
      return { name: distributor.name };
    });
  });
