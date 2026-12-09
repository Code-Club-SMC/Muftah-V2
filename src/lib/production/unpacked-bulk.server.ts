import Big from "big.js";
import { and, desc, eq, gt, inArray, or, sql } from "drizzle-orm";
import type { db } from "@/db";
import { mixingRuns } from "@/db/schemas/production-schema";
import { leftoverTotals } from "@/lib/production/leftover-moves.server";

type Reader = Pick<typeof db, "query" | "select">;

// Unpacked bulk on one factory floor, batch by batch, with the same rule as packing:
// produced plus leftover received, minus reserved, packing loss and leftover moved out.
export async function unpackedBulk(reader: Reader, warehouseId: string) {
  const batches = await reader.query.mixingRuns.findMany({
    columns: {
      id: true,
      batchId: true,
      actualBulkProduced: true,
      bulkUnit: true,
    },
    // Completed output, plus batches holding leftover received from another batch,
    // even while they are still mixing, so moved kg never drops out of floor stock.
    where: and(
      eq(mixingRuns.warehouseId, warehouseId),
      or(
        and(eq(mixingRuns.status, "completed"), gt(mixingRuns.actualBulkProduced, "0")),
        and(
          inArray(mixingRuns.status, ["completed", "in_progress"]),
          // Inner columns by name: the relational query would re-qualify them with its own alias.
          sql`${mixingRuns.id} in (select "to_mixing_run_id" from "batch_leftover_moves" where "undone_at" is null)`,
        ),
      ),
    ),
    with: {
      formula: { columns: { name: true } },
      packingReceipts: { columns: { lossBulk: true } },
      packagingAllocations: {
        columns: { status: true, allocatedBulkQuantity: true },
      },
    },
    orderBy: [desc(mixingRuns.actualCompletionDate), desc(mixingRuns.id)],
  });
  const leftover = await leftoverTotals(reader, batches.map((batch) => batch.id));
  const mixedBulk = batches.flatMap((batch) => {
    // Match the reservation rule used when creating a packing job.
    const reserved = batch.packagingAllocations
      .filter((allocation) => allocation.status !== "cancelled")
      .reduce(
        (sum, allocation) => sum.plus(allocation.allocatedBulkQuantity),
        new Big(0),
      );
    const loss = (batch.packingReceipts ?? []).reduce((total, receipt) => total.plus(receipt.lossBulk), new Big(0));
    // Same rule as packing: produced plus leftover received, minus reserved, packing loss and leftover moved out.
    const moves = leftover.get(batch.id)!;
    const remaining = new Big(batch.actualBulkProduced ?? 0).plus(moves.receivedQty).minus(reserved).minus(loss).minus(moves.movedQty);
    const available = remaining.gt(0) ? remaining : new Big(0);
    const hasPendingPacking = batch.packagingAllocations.some(
      (allocation) =>
        allocation.status === "allocated" ||
        allocation.status === "in_progress",
    );
    if (available.eq(0) && !hasPendingPacking) return [];
    return [
      {
        id: batch.id,
        batchId: batch.batchId,
        formulaName: batch.formula.name,
        bulkUnit: batch.bulkUnit,
        producedQuantity: new Big(batch.actualBulkProduced ?? 0).toString(),
        reservedQuantity: reserved.toString(),
        availableQuantity: available.toString(),
      },
    ];
  });
  return mixedBulk;
}
