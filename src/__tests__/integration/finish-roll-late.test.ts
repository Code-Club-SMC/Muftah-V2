import Big from "big.js";
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { packagingMaterials } from "@/db";
import { filmRolls, packagingAllocations, packagingMaterialsUsed, packingFilmRolls, packingMaterialUse } from "@/db/schemas/production-schema";
import { finishedGoodsStock } from "@/db/schemas/inventory-schema";
import { recordBatchPackingCore } from "@/server-functions/manufacturing/packaging/batch-packing-core.server";
import { finishRollLateCore } from "@/server-functions/manufacturing/packaging/finish-roll-late-core.server";
import { findOrCreateLot, lockMaterialStock, moveLotStock } from "@/lib/inventory/material-lots.server";
import { fixture } from "./batch-packing-fixture";

describe.skipIf(!process.env.TEST_DATABASE_URL)("finishing a forgotten roll on its last packing", () => {
  it("records the kg left as that packing's loss and adds the cost left to its formats", () => fixture(async (tx, f) => {
    await tx.update(packagingMaterials).set({ measuredInKg: true, weightPerPack: "1.000", pricePerKg: "520", costPerUnit: "520" }).where(eq(packagingMaterials.id, f.primary.id));
    const ref = { materialType: "packaging" as const, materialId: f.primary.id };
    await lockMaterialStock(tx, [f.warehouse.id], [ref]);
    const lot = await findOrCreateLot(tx, ref, "520");
    await moveLotStock(tx, { ref, lotId: lot.id, warehouseId: f.warehouse.id, delta: "5", sourceType: "purchase" });
    await moveLotStock(tx, { ref, lotId: f.packLot.id, warehouseId: f.warehouse.id, delta: "-10000", sourceType: "adjustment" });
    const actor = { ...f.actor, name: "Packing actor" };
    // 27 cartons × 40 = 1,080 packs of 1 g. Roll A 1 kg finished after 900 packs, roll B 2 kg left on with 1.82 kg.
    const lines = [{ recipeId: f.formats[0].id, fullCartons: 27, partialPacks: 0, loosePacks: 0 }];
    const first = await recordBatchPackingCore(tx, { ...f.input, lines, lotPicks: [
      { materialId: f.primary.id, rolls: [{ weightKg: "1", finished: true, packs: 900 }, { weightKg: "2", finished: false }], picks: [] },
      { materialId: f.master.id, taken: "27", picks: [{ lotId: f.cartonLot.id, quantity: "27" }] },
    ] }, f.actor);
    const [open] = await tx.select().from(filmRolls).where(and(eq(filmRolls.materialId, f.primary.id), eq(filmRolls.status, "open")));
    const [stockBefore] = await tx.select().from(finishedGoodsStock).where(and(eq(finishedGoodsStock.warehouseId, f.warehouse.id), eq(finishedGoodsStock.recipeId, f.formats[0].id)));

    const result = await finishRollLateCore(tx, { rollId: open.id, mixingRunId: f.run.id }, actor);
    expect([result.batchId, result.lossKg]).toEqual([f.run.batchId, "1.820"]);

    // Roll B is finished on packing 1 and fully charged: 1040 − 93.60 = 946.40 more.
    const [roll] = await tx.select().from(filmRolls).where(eq(filmRolls.id, open.id));
    expect([roll.status, roll.remainingKg, roll.costCharged, roll.finishedReceiptId]).toEqual(["finished", "0.000", "1040.00", first.receiptId]);
    const [line] = await tx.select().from(packingFilmRolls).where(and(eq(packingFilmRolls.receiptId, first.receiptId), eq(packingFilmRolls.filmRollId, open.id)));
    expect([line.finished, line.lossKg]).toEqual([true, "1.820"]);
    const [use] = await tx.select().from(packingMaterialUse).where(and(eq(packingMaterialUse.receiptId, first.receiptId), eq(packingMaterialUse.materialId, f.primary.id)));
    expect([use.usedQuantity, use.extraQuantity, use.totalCost, use.extraCost, use.lossShoppers, use.expectedShoppers]).toEqual(["3.000", "1.920", "1560.00", "998.40", 1920, 3000]);
    const [allocation] = await tx.select().from(packagingAllocations).where(eq(packagingAllocations.packingReceiptId, first.receiptId));
    expect([allocation.totalPackagingCost, allocation.actualCostPerPack]).toEqual(["1695.00", new Big(allocation.totalProductionCost!).div(1080).toFixed(4)]);
    const used = await tx.select().from(packagingMaterialsUsed).where(and(eq(packagingMaterialsUsed.packagingAllocationId, allocation.id), eq(packagingMaterialsUsed.materialId, f.primary.id)));
    expect(used.some((row) => row.quantityUsed === "1.820" && row.totalCost === "946.40")).toBe(true);
    const [stockAfter] = await tx.select().from(finishedGoodsStock).where(eq(finishedGoodsStock.id, stockBefore.id));
    expect(Number(stockAfter.totalInventoryValue) - Number(stockBefore.totalInventoryValue)).toBeCloseTo(946.4, 2);

    await expect(finishRollLateCore(tx, { rollId: open.id, mixingRunId: f.run.id }, actor)).rejects.toThrow("no longer on the machine");
  }));
});
