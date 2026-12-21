import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { packagingMaterials } from "@/db";
import { batchPackingReceipts, filmRolls, packagingAllocations, packingFilmRolls, packingMaterialUse } from "@/db/schemas/production-schema";
import { recordBatchPackingCore } from "@/server-functions/manufacturing/packaging/batch-packing-core.server";
import { findOrCreateLot, lockMaterialStock, moveLotStock } from "@/lib/inventory/material-lots.server";
import { fixture, record } from "./batch-packing-fixture";

describe.skipIf(!process.env.TEST_DATABASE_URL)("packing with actual use", () => {
  it("carries an unfinished roll to the next packing and charges its leftover when finished", () => fixture(async (tx, f) => {
    await tx.update(packagingMaterials).set({ measuredInKg: true, weightPerPack: "1.000", pricePerKg: "520", costPerUnit: "520" }).where(eq(packagingMaterials.id, f.primary.id));
    const shopperRef = { materialType: "packaging" as const, materialId: f.primary.id };
    await lockMaterialStock(tx, [f.warehouse.id], [shopperRef]);
    const shopperLot = await findOrCreateLot(tx, shopperRef, "520");
    await moveLotStock(tx, { ref: shopperRef, lotId: shopperLot.id, warehouseId: f.warehouse.id, delta: "5", sourceType: "purchase" });
    // The seeded 2-rupee lot would come first, so empty it: film now comes only from the KG lot.
    await moveLotStock(tx, { ref: shopperRef, lotId: f.packLot.id, warehouseId: f.warehouse.id, delta: "-10000", sourceType: "adjustment" });
    const film = (rolls: { weightKg: string; finished: boolean; packs?: number; carriedRollId?: string }[]) => ({ materialId: f.primary.id, rolls, picks: [] });
    const cartons = (n: number) => ({ materialId: f.master.id, taken: String(n), picks: [{ lotId: f.cartonLot.id, quantity: String(n) }] });

    // Packing 1: 27 cartons × 40 = 1,080 packs of 1 g. Roll A 1 kg finished after 900 packs (0.1 kg loss). Roll B 2 kg carries on (180 packs).
    const lines1 = [{ recipeId: f.formats[0].id, fullCartons: 27, partialPacks: 0, loosePacks: 0 }];
    await expect(recordBatchPackingCore(tx, { ...f.input, lines: lines1, lotPicks: [film([{ weightKg: "6", finished: false }]), cartons(27)] }, f.actor))
      .rejects.toThrow("not enough stock for a 6 kg roll");
    const first = await recordBatchPackingCore(tx, { ...f.input, lines: lines1, lotPicks: [film([{ weightKg: "1", finished: true, packs: 900 }, { weightKg: "2", finished: false }]), cartons(27)] }, f.actor);
    const [use1] = await tx.select().from(packingMaterialUse).where(and(eq(packingMaterialUse.receiptId, first.receiptId), eq(packingMaterialUse.materialId, f.primary.id)));
    // Charged: roll A whole (520) + 0.18 kg of roll B (93.60). Loss cost = 520 − 0.9 × 520.
    expect([use1.usedQuantity, use1.extraQuantity, use1.totalCost, use1.extraCost, use1.lossShoppers]).toEqual(["1.180", "0.100", "613.60", "52.00", 100]);
    const [allocation] = await tx.select().from(packagingAllocations).where(eq(packagingAllocations.packingReceiptId, first.receiptId));
    expect(allocation.totalPackagingCost).toBe("748.60"); // 613.60 film + 27 × 5 carton
    const [open] = await tx.select().from(filmRolls).where(and(eq(filmRolls.materialId, f.primary.id), eq(filmRolls.status, "open")));
    expect([open.weightKg, open.remainingKg, open.totalCost, open.costCharged, open.costPerKg]).toEqual(["2.000", "1.820", "1040.00", "93.60", "520.0000"]);

    // Packing 2 must continue roll B.
    const lines2 = [{ recipeId: f.formats[0].id, fullCartons: 20, partialPacks: 0, loosePacks: 0 }]; // 800 packs
    const input2 = { ...f.input, requestId: randomUUID(), lines: lines2 };
    await expect(recordBatchPackingCore(tx, { ...input2, lotPicks: [film([{ weightKg: "2", finished: false }]), cartons(20)] }, f.actor))
      .rejects.toThrow("has a roll on the machine with 1.82 kg left. Continue it first.");
    await expect(recordBatchPackingCore(tx, { ...input2, lotPicks: [film([{ weightKg: "1.82", finished: false, carriedRollId: "stale" }]), cartons(20)] }, f.actor))
      .rejects.toThrow("The roll on the machine changed. Reload packing.");
    await expect(recordBatchPackingCore(tx, { ...input2, lotPicks: [film([{ weightKg: "9", finished: true, packs: 700, carriedRollId: open.id }]), cartons(20)] }, f.actor))
      .rejects.toThrow("The roll on the machine changed. Reload packing.");
    // Roll B (1.82 kg left) finished after 700 packs = 0.7 kg, so 1.12 kg loss. Roll C 2 kg carries on with the last 100 packs.
    const second = await recordBatchPackingCore(tx, { ...input2, lotPicks: [film([{ weightKg: "1.820", finished: true, packs: 700, carriedRollId: open.id }, { weightKg: "2", finished: false }]), cartons(20)] }, f.actor);
    const [use2] = await tx.select().from(packingMaterialUse).where(and(eq(packingMaterialUse.receiptId, second.receiptId), eq(packingMaterialUse.materialId, f.primary.id)));
    // Charged: rest of roll B (1040 − 93.60 = 946.40) + 0.1 kg of roll C (52.00). Loss cost = 946.40 − 0.7 × 520.
    expect([use2.usedQuantity, use2.extraQuantity, use2.totalCost, use2.extraCost, use2.lossShoppers]).toEqual(["1.920", "1.120", "998.40", "582.40", 1120]);
    const rolls = await tx.select().from(filmRolls).where(eq(filmRolls.materialId, f.primary.id));
    expect(rolls.map((roll) => [roll.weightKg, roll.remainingKg, roll.status, roll.costCharged]).sort()).toEqual([
      ["1.000", "0.000", "finished", "520.00"], ["2.000", "0.000", "finished", "1040.00"], ["2.000", "1.900", "open", "52.00"],
    ]);
    const lines = await tx.select().from(packingFilmRolls).where(eq(packingFilmRolls.receiptId, second.receiptId)).orderBy(packingFilmRolls.position);
    expect(lines.map((line) => [line.filmRollId === open.id, line.weightKg, line.packs, line.lossKg])).toEqual([[true, "1.820", 700, "1.120"], [false, "2.000", 100, "0.000"]]);
  }));

  it("takes a new roll from the old lot's last kg first, then the next lot", () => fixture(async (tx, f) => {
    await tx.update(packagingMaterials).set({ measuredInKg: true, weightPerPack: "1.000" }).where(eq(packagingMaterials.id, f.primary.id));
    const ref = { materialType: "packaging" as const, materialId: f.primary.id };
    await lockMaterialStock(tx, [f.warehouse.id], [ref]);
    await moveLotStock(tx, { ref, lotId: f.packLot.id, warehouseId: f.warehouse.id, delta: "-9999", sourceType: "adjustment" }); // 1 kg left at Rs 2
    const newer = await findOrCreateLot(tx, ref, "500");
    await moveLotStock(tx, { ref, lotId: newer.id, warehouseId: f.warehouse.id, delta: "5", sourceType: "purchase" });
    const lines = [{ recipeId: f.formats[0].id, fullCartons: 1, partialPacks: 0, loosePacks: 0 }]; // 40 packs = 0.04 kg
    const result = await recordBatchPackingCore(tx, { ...f.input, lines, lotPicks: [
      { materialId: f.primary.id, rolls: [{ weightKg: "3", finished: false }], picks: [] },
      { materialId: f.master.id, taken: "1", picks: [{ lotId: f.cartonLot.id, quantity: "1" }] },
    ] }, f.actor);
    const [roll] = await tx.select().from(filmRolls).where(eq(filmRolls.openedReceiptId, result.receiptId));
    // 1 kg × 2 + 2 kg × 500 = 1002 for 3 kg.
    expect([roll.lotId, roll.totalCost, roll.costPerKg, roll.remainingKg]).toEqual([f.packLot.id, "1002.00", "334.0000", "2.960"]);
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

  it("uses KG packaging by count: pieces times one pack's grams leave stock, and the reel on the machine stays", () => fixture(async (tx, f) => {
    await tx.update(packagingMaterials).set({ measuredInKg: true, weightPerPack: "20.000", pricePerKg: "500", costPerUnit: "500" }).where(eq(packagingMaterials.id, f.primary.id));
    const ref = { materialType: "packaging" as const, materialId: f.primary.id };
    await lockMaterialStock(tx, [f.warehouse.id], [ref]);
    await moveLotStock(tx, { ref, lotId: f.packLot.id, warehouseId: f.warehouse.id, delta: "-10000", sourceType: "adjustment" });
    const kgLot = await findOrCreateLot(tx, ref, "500");
    await moveLotStock(tx, { ref, lotId: kgLot.id, warehouseId: f.warehouse.id, delta: "5", sourceType: "purchase" });
    const lines = [{ recipeId: f.formats[0].id, fullCartons: 2, partialPacks: 0, loosePacks: 0 }]; // 80 packs of 20 g
    const carton = { materialId: f.master.id, taken: "2", picks: [{ lotId: f.cartonLot.id, quantity: "2" }] };
    // Packing 1 on a reel: a 2 kg roll stays on the machine with 0.4 kg left; 3 kg left in stock.
    await recordBatchPackingCore(tx, { ...f.input, lines, lotPicks: [{ materialId: f.primary.id, rolls: [{ weightKg: "2", finished: false }], picks: [] }, carton] }, f.actor);
    const [open] = await tx.select().from(filmRolls).where(and(eq(filmRolls.materialId, f.primary.id), eq(filmRolls.status, "open")));

    const byCount = (taken: string, reason?: "broken") => ({ materialId: f.primary.id, byCount: true, taken, ...(reason ? { reason } : {}), picks: [] });
    const input = () => ({ ...f.input, requestId: randomUUID(), lines });
    await expect(recordBatchPackingCore(tx, { ...input(), lotPicks: [byCount("80.5"), carton] }, f.actor)).rejects.toThrow("whole number");
    await expect(recordBatchPackingCore(tx, { ...input(), lotPicks: [byCount("83"), carton] }, f.actor)).rejects.toThrow("Pick a reason for extra");
    await expect(recordBatchPackingCore(tx, { ...input(), lotPicks: [byCount("200"), carton] }, f.actor)).rejects.toThrow("Pick a reason");
    await expect(recordBatchPackingCore(tx, { ...input(), lotPicks: [byCount("200", "broken"), carton] }, f.actor)).rejects.toThrow("not enough stock for 4 kg");
    await expect(recordBatchPackingCore(tx, { ...input(), lotPicks: [byCount("80"), { ...carton, byCount: true }] }, f.actor)).rejects.toThrow("no reel or count choice");

    // 83 pieces × 20 g = 1.66 kg at Rs 500 = 830. 3 extra pieces = 0.06 kg, Rs 30, with a reason.
    const counted = await recordBatchPackingCore(tx, { ...input(), lotPicks: [byCount("83", "broken"), carton] }, f.actor);
    const [use] = await tx.select().from(packingMaterialUse).where(and(eq(packingMaterialUse.receiptId, counted.receiptId), eq(packingMaterialUse.materialId, f.primary.id)));
    expect([use.measuredInKg, use.neededQuantity, use.takenQuantity, use.usedQuantity, use.extraQuantity, use.totalCost, use.extraCost, use.reason]).toEqual([true, "80.000", "83.000", "1.660", "0.060", "830.00", "30.00", "broken"]);
    expect([use.shopperWeightGrams, use.expectedShoppers, use.actualShoppers, use.lossShoppers]).toEqual(["20.000", 83, 80, 3]);
    expect(await tx.select().from(packingFilmRolls).where(eq(packingFilmRolls.receiptId, counted.receiptId))).toEqual([]);
    const [still] = await tx.select().from(filmRolls).where(eq(filmRolls.id, open.id));
    expect([still.status, still.remainingKg]).toEqual(["open", open.remainingKg]);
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
