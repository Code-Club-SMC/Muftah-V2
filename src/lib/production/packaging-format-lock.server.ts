import { and, gt, inArray, ne, or } from "drizzle-orm";
import type { db as appDb } from "@/db";
import { finishedGoodsStock } from "@/db/schemas/inventory-schema";
import { packagingAllocations } from "@/db/schemas/production-schema";
import type { PackagingFormatLockInfo } from "./packaging-format-lock";

type DbOrTx = Pick<typeof appDb, "selectDistinct">;

export async function getPackagingFormatLocks(
  database: DbOrTx,
  recipeIds: readonly string[],
): Promise<Map<string, PackagingFormatLockInfo>> {
  const result = new Map<string, PackagingFormatLockInfo>();
  if (recipeIds.length === 0) return result;

  const uniqueIds = [...new Set(recipeIds)];
  const [jobRows, stockRows] = await Promise.all([
    database
      .selectDistinct({ recipeId: packagingAllocations.recipeId })
      .from(packagingAllocations)
      .where(
        and(
          inArray(packagingAllocations.recipeId, uniqueIds),
          ne(packagingAllocations.status, "cancelled"),
        ),
      ),
    database
      .selectDistinct({ recipeId: finishedGoodsStock.recipeId })
      .from(finishedGoodsStock)
      .where(
        and(
          inArray(finishedGoodsStock.recipeId, uniqueIds),
          or(
            gt(finishedGoodsStock.quantityCartons, 0),
            gt(finishedGoodsStock.quantityContainers, 0),
            gt(finishedGoodsStock.quantityOutsidePacks, 0),
          ),
        ),
      ),
  ]);

  const jobSet = new Set(jobRows.map((row) => row.recipeId));
  const stockSet = new Set(stockRows.map((row) => row.recipeId));

  for (const id of uniqueIds) {
    if (jobSet.has(id)) {
      result.set(id, { isDefinitionLocked: true, lockReason: "packing_jobs" });
    } else if (stockSet.has(id)) {
      result.set(id, { isDefinitionLocked: true, lockReason: "finished_stock" });
    } else {
      result.set(id, { isDefinitionLocked: false, lockReason: null });
    }
  }

  return result;
}
