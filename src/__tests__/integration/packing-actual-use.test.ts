import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { packagingMaterials } from "@/db";
import { batchPackingReceipts, packagingAllocations, packingFilmRolls, packingMaterialUse } from "@/db/schemas/production-schema";
import { recordBatchPackingCore } from "@/server-functions/manufacturing/packaging/batch-packing-core.server";
import { findOrCreateLot, lockMaterialStock, moveLotStock } from "@/lib/inventory/material-lots.server";
import { fixture, record } from "./batch-packing-fixture";

describe.skipIf(!process.env.TEST_DATABASE_URL)("packing with actual use", () => {
  it("takes film rolls from picked lots, with a finished roll's leftover as loss", () => fixture(async (tx, f) => {
    await tx.update(packagingMaterials).set({ measuredInKg: true, weightPerPack: "1.000", pricePerKg: "520", costPerUnit: "520" }).where(eq(packagingMaterials.id, f.primary.id));
    const shopperRef = { materialType: "packaging" as const, materialId: f.primary.id };
    await lockMaterialStock(tx, [f.warehouse.id], [shopperRef]);
    const shopperLot = await findOrCreateLot(tx, shopperRef, "520");
    await moveLotStock(tx, { ref: shopperRef, lotId: shopperLot.id, warehouseId: f.warehouse.id, delta: "5", sourceType: "purchase" });
    // The seeded 2-rupee lot would come first, so empty it: film now comes only from the KG lot.
    await moveLotStock(tx, { ref: shopperRef, lotId: f.packLot.id, warehouseId: f.warehouse.id, delta: "-10000", sourceType: "adjustment" });
    // 27 cartons × 40 = 1,080 packs of 1 g film.
    const lines = [{ recipeId: f.formats[0].id, fullCartons: 27, partialPacks: 0, loosePacks: 0 }];
    const carton = { materialId: f.master.id, taken: "27", picks: [{ lotId: f.cartonLot.id, quantity: "27" }] };
    const film = (rolls: { weightKg: string; finished: boolean; packs?: number }[], quantity: string) =>
      ({ materialId: f.primary.id, rolls, picks: [{ lotId: shopperLot.id, quantity }] });
    await expect(recordBatchPackingCore(tx, { ...f.input, lines, lotPicks: [{ materialId: f.primary.id, picks: [{ lotId: shopperLot.id, quantity: "1" }] }, carton] }, f.actor))
      .rejects.toThrow("add the film roll you put on the machine");
    await expect(recordBatchPackingCore(tx, { ...f.input, lines, lotPicks: [film([{ weightKg: "0.5", finished: true, packs: 900 }, { weightKg: "2", finished: false }], "0.68"), carton] }, f.actor))
      .rejects.toThrow("900 packs need 0.900 kg but the roll is 0.500 kg");

    // Roll 1: 1 kg, finished after 900 packs = 0.9 kg, so 0.1 kg loss. Roll 2: 2 kg, the last 180 packs = 0.18 kg.
    const result = await recordBatchPackingCore(tx, { ...f.input, lines, lotPicks: [film([{ weightKg: "1", finished: true, packs: 900 }, { weightKg: "2", finished: false }], "1.18"), carton] }, f.actor);
    const [use] = await tx.select().from(packingMaterialUse).where(and(eq(packingMaterialUse.receiptId, result.receiptId), eq(packingMaterialUse.materialId, f.primary.id)));
    expect([use.measuredInKg, use.neededQuantity, use.usedQuantity, use.extraQuantity, use.takenQuantity, use.totalCost, use.extraCost, use.expectedShoppers, use.actualShoppers, use.lossShoppers])
      .toEqual([true, "1080.000", "1.180", "0.100", null, "613.60", "52.00", 1180, 1080, 100]);
    const rolls = await tx.select().from(packingFilmRolls).where(eq(packingFilmRolls.receiptId, result.receiptId)).orderBy(packingFilmRolls.position);
    expect(rolls.map((roll) => [roll.position, roll.weightKg, roll.packs, roll.filmUsedKg, roll.finished, roll.lossKg]))
      .toEqual([[1, "1.000", 900, "0.900", true, "0.100"], [2, "2.000", 180, "0.180", false, "0.000"]]);
    const [allocation] = await tx.select().from(packagingAllocations).where(eq(packagingAllocations.packingReceiptId, result.receiptId));
    expect(allocation.totalPackagingCost).toBe("748.60"); // 613.60 film + 27 × 5 carton
  }));

  it("records the count taken: above needed is loss with a reason, below needed still takes the need", () => fixture(async (tx, f) => {
    const lines = [{ recipeId: f.formats[0].id, fullCartons: 2, partialPacks: 0, loosePacks: 0 }]; // 80 packs, 2 cartons
    const carton = { materialId: f.master.id, taken: "2", picks: [{ lotId: f.cartonLot.id, quantity: "2" }] };
    const pouch = (taken: string, quantity: string, reason?: "broken") => ({ materialId: f.primary.id, taken, ...(reason ? { reason } : {}), picks: [{ lotId: f.packLot.id, quantity }] });
    await expect(recordBatchPackingCore(tx, { ...f.input, lines, lotPicks: [{ materialId: f.primary.id, picks: [{ lotId: f.packLot.id, quantity: "80" }] }, carton] }, f.actor)).rejects.toThrow("enter the count taken");
    await expect(recordBatchPackingCore(tx, { ...f.input, lines, lotPicks: [pouch("83", "83"), carton] }, f.actor)).rejects.toThrow("Pick a reason for extra");
    await expect(recordBatchPackingCore(tx, { ...f.input, lines, lotPicks: [pouch("83", "80", "broken"), carton] }, f.actor)).rejects.toThrow("but 83 pcs is needed");
    const over = await recordBatchPackingCore(tx, { ...f.input, lines, lotPicks: [pouch("83", "83", "broken"), carton] }, f.actor);
    const [lost] = await tx.select().from(packingMaterialUse).where(and(eq(packingMaterialUse.receiptId, over.receiptId), eq(packingMaterialUse.materialId, f.primary.id)));
    expect([lost.neededQuantity, lost.takenQuantity, lost.usedQuantity, lost.extraQuantity, lost.extraCost, lost.reason]).toEqual(["80.000", "83.000", "83.000", "3.000", "6.00", "broken"]);

    const under = await recordBatchPackingCore(tx, { ...f.input, requestId: randomUUID(), lines, lotPicks: [pouch("78", "80"), carton] }, f.actor);
    const [short] = await tx.select().from(packingMaterialUse).where(and(eq(packingMaterialUse.receiptId, under.receiptId), eq(packingMaterialUse.materialId, f.primary.id)));
    expect([short.neededQuantity, short.takenQuantity, short.usedQuantity, short.extraQuantity, short.reason]).toEqual(["80.000", "78.000", "80.000", "0.000", null]);
  }));

  it("counts cartons from full and part-filled cartons, and asks none for loose-only packs", () => fixture(async (tx, f) => {
    // 250 g format: 2 full cartons × 40 + 1 part carton of 10 + 30 loose = 120 packs in 3 cartons.
    // 1 kg format: loose only, no carton. 5 packs.
    const lines = [
      { recipeId: f.formats[0].id, fullCartons: 2, partialPacks: 10, loosePacks: 30 },
      { recipeId: f.formats[3].id, fullCartons: 0, partialPacks: 0, loosePacks: 5 },
    ];
    const result = await recordBatchPackingCore(tx, { ...f.input, lines, lotPicks: [
      { materialId: f.primary.id, taken: "125", picks: [{ lotId: f.packLot.id, quantity: "125" }] },
      { materialId: f.master.id, taken: "4", reason: "torn", picks: [{ lotId: f.cartonLot.id, quantity: "4" }] },
    ] }, f.actor);
    const use = await tx.select().from(packingMaterialUse).where(eq(packingMaterialUse.receiptId, result.receiptId));
    const carton = use.find((row) => row.materialId === f.master.id)!;
    const pouch = use.find((row) => row.materialId === f.primary.id)!;
    expect([carton.neededQuantity, carton.takenQuantity, carton.extraQuantity, carton.reason]).toEqual(["3.000", "4.000", "1.000", "torn"]);
    expect([pouch.neededQuantity, pouch.extraQuantity]).toEqual(["125.000", "0.000"]);
  }));

  it("saves the powder loss reason code and its note", () => fixture(async (tx, f) => {
    // The seeded input packs all 500 kg, so pack less to leave room for the loss.
    const input = { ...f.input, lines: [f.input.lines[0]] };
    await expect(record(tx, { ...input, lossBulk: "1" }, f.actor)).rejects.toThrow("Pick a reason for powder loss");
    const result = await record(tx, { ...input, lossBulk: "1", lossReason: "stuck_in_machine", lossNote: "hopper" }, f.actor);
    const [receipt] = await tx.select().from(batchPackingReceipts).where(eq(batchPackingReceipts.id, result.receiptId));
    expect([receipt.lossReasonCode, receipt.lossReason]).toEqual(["stuck_in_machine", "hopper"]);
  }));
});
