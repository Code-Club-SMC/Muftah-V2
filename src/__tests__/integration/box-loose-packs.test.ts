import Big from "big.js";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { adjustmentLog, cartons } from "@/db/schemas/manufacturing-schema";
import { finishedGoodsStock } from "@/db/schemas/inventory-schema";
import { boxLoosePacks, loosePacksOverview } from "@/lib/cartons/box-loose-packs.server";
import { listLotBalances } from "@/lib/inventory/material-lots.server";
import { fixture, record } from "./batch-packing-fixture";

describe.skipIf(!process.env.TEST_DATABASE_URL)("packing loose packs into cartons", () => {
  it("fills part-filled cartons first, starts new ones from carton stock, and keeps the pack count", () => fixture(async (tx, f) => {
    const recipeId = f.formats[1].id; // 20 packs per carton
    await record(tx, { ...f.input, requestId: randomUUID(), lines: [{ recipeId, fullCartons: 1, partialPacks: 5, loosePacks: 30 }] }, f.actor);
    const stockOf = async () => (await tx.select().from(finishedGoodsStock).where(and(eq(finishedGoodsStock.warehouseId, f.warehouse.id), eq(finishedGoodsStock.recipeId, recipeId))))[0];
    const before = await stockOf();
    expect(before.quantityOutsidePacks).toBe(30);
    const cartonStock = async () => (await listLotBalances(tx, f.warehouse.id, { materialType: "packaging", materialId: f.master.id })).reduce((sum, lot) => sum.plus(lot.quantity), new Big(0)).toNumber();
    const emptyBefore = await cartonStock();

    const overview = await loosePacksOverview(tx, recipeId);
    expect(overview.capacity).toBe(20);
    expect(overview.floors.map((floor) => [floor.loose, floor.partial.map((carton) => carton.currentPacks)])).toEqual([[30, [5]]]);

    await expect(boxLoosePacks(tx, { recipeId, warehouseId: f.warehouse.id, packs: 31 }, f.actor.id)).rejects.toThrow("Only 30 loose packs");
    const result = await boxLoosePacks(tx, { recipeId, warehouseId: f.warehouse.id, packs: 27 }, f.actor.id);
    expect(result).toEqual({ success: true, filled: 1, newCartons: 1, cartonCost: "5.00" });

    const rows = await tx.select().from(cartons).where(and(eq(cartons.recipeId, recipeId), eq(cartons.warehouseId, f.warehouse.id)));
    expect(rows.map((row) => [row.currentPacks, row.status]).sort()).toEqual([[12, "PARTIAL"], [20, "COMPLETE"], [20, "COMPLETE"]]);
    const after = await stockOf();
    expect(after.quantityOutsidePacks).toBe(3);
    // Same 55 packs: cartons plus loose still add up to stock.
    const units = after.quantityCartons * 20 + after.quantityContainers;
    expect(units).toBe(before.quantityCartons * 20 + before.quantityContainers);
    expect(rows.reduce((sum, row) => sum + row.currentPacks, 0) + after.quantityOutsidePacks!).toBe(units);
    expect(new Big(after.totalInventoryValue!).minus(before.totalInventoryValue!).toFixed(2)).toBe("5.00");
    expect(await cartonStock()).toBe(emptyBefore - 1);
    const logs = await tx.select().from(adjustmentLog).where(eq(adjustmentLog.type, "LOOSE_BOXED"));
    expect(logs.filter((log) => rows.some((row) => row.id === log.cartonId)).map((log) => log.delta).sort()).toEqual([12, 15]);
  }));
});
