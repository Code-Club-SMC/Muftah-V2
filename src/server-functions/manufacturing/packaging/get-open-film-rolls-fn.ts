import { createServerFn } from "@tanstack/react-start";
import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { batchPackingReceipts, filmRolls, mixingRuns } from "@/db/schemas/production-schema";
import { packagingMaterials, warehouses } from "@/db/schemas/inventory-schema";
import { requireAuthMiddleware } from "@/lib/middlewares";
import { hasPermission } from "@/lib/rbac";

// Read-only: film rolls on the machine, waiting to be continued by the next packing of that film.
export const getOpenFilmRollsFn = createServerFn()
  .middleware([requireAuthMiddleware])
  .handler(async ({ context }) => {
    const permissions = context.authContext.permissions;
    if (!(hasPermission(permissions, "manufacturing.run.manage") || hasPermission(permissions, "manufacturing.run.read") || hasPermission(permissions, "manufacturing.view")))
      throw new Error("You do not have permission to view film rolls");
    return db.select({ id: filmRolls.id, film: packagingMaterials.name, floor: warehouses.name, weightKg: filmRolls.weightKg, remainingKg: filmRolls.remainingKg, totalCost: filmRolls.totalCost, costCharged: filmRolls.costCharged, batchId: mixingRuns.batchId, openedAt: filmRolls.openedAt })
      .from(filmRolls)
      .innerJoin(packagingMaterials, eq(packagingMaterials.id, filmRolls.materialId))
      .innerJoin(warehouses, eq(warehouses.id, filmRolls.warehouseId))
      .innerJoin(batchPackingReceipts, eq(batchPackingReceipts.id, filmRolls.openedReceiptId))
      .innerJoin(mixingRuns, eq(mixingRuns.id, batchPackingReceipts.mixingRunId))
      .where(eq(filmRolls.status, "open"))
      .orderBy(asc(packagingMaterials.name));
  });
