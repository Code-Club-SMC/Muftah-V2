import Big from "big.js";
import { and, desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import type { db } from "@/db";
import { batchPackingReceipts, filmRolls, mixingRuns, packagingAllocations, packagingMaterialsUsed, packingFilmRolls, packingMaterialUse } from "@/db/schemas/production-schema";
import { finishedGoodsStock, packagingMaterials, wacHistory } from "@/db/schemas/inventory-schema";
import type { LogActivityParams } from "@/lib/activity-logger.server";
import { lockFinishedGoods } from "@/lib/production/finished-goods-lock.server";
import { authorizePacking, type PackingActor } from "./batch-packing-core.server";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Actor = PackingActor & { name: string };

// Sent from a batch's packing screen: the roll on the machine was used up in the last packing that used it,
// but nobody ticked Finish roll there. mixingRunId is the batch whose screen it was sent from.
export const finishRollLateSchema = z.object({ rollId: z.string().min(1), mixingRunId: z.string().min(1) });

// Finishes the roll on the last packing that used it, as if Finish roll had been ticked there.
// Its kg left become that packing's film loss, and its cost not yet charged goes to that packing's
// formats (split by the film each used) and to their finished goods value. No stock moves:
// the roll left stock whole when it was put on the machine.
export async function finishRollLateCore(tx: Tx, input: z.infer<typeof finishRollLateSchema>, actor: Actor) {
  const data = finishRollLateSchema.parse(input);
  const [run] = await tx.select().from(mixingRuns).where(eq(mixingRuns.id, data.mixingRunId)).for("update");
  if (!run) throw new Error("Mixing batch not found");
  authorizePacking(actor, run.operatorId);
  if (run.status !== "completed") throw new Error("Complete the mixing batch before recording packing");
  const [roll] = await tx.select().from(filmRolls).where(eq(filmRolls.id, data.rollId)).for("update");
  if (!roll) throw new Error("Film roll not found.");
  if (roll.warehouseId !== run.warehouseId) throw new Error("This roll is on another factory floor.");
  if (roll.status !== "open") throw new Error("This roll is no longer on the machine. Reload packing.");
  const leftKg = new Big(roll.remainingKg);
  if (leftKg.lte(0)) throw new Error("This roll has no film left.");

  const [last] = await tx.select({ line: packingFilmRolls, receipt: batchPackingReceipts, batchId: mixingRuns.batchId })
    .from(packingFilmRolls)
    .innerJoin(batchPackingReceipts, eq(batchPackingReceipts.id, packingFilmRolls.receiptId))
    .innerJoin(mixingRuns, eq(mixingRuns.id, batchPackingReceipts.mixingRunId))
    .where(eq(packingFilmRolls.filmRollId, roll.id))
    .orderBy(desc(packingFilmRolls.createdAt), desc(packingFilmRolls.position)).limit(1);
  if (!last) throw new Error("No packing has used this roll yet.");
  const receipt = last.receipt;
  const [film] = await tx.select().from(packagingMaterials).where(eq(packagingMaterials.id, roll.materialId));
  const costLeft = new Big(roll.totalCost).minus(roll.costCharged);

  // The roll's line on that packing, and the packing's film line, now carry the loss.
  await tx.update(packingFilmRolls).set({ finished: true, lossKg: new Big(last.line.lossKg).plus(leftKg).toFixed(3) }).where(eq(packingFilmRolls.id, last.line.id));
  const [use] = await tx.select().from(packingMaterialUse).where(and(eq(packingMaterialUse.receiptId, receipt.id), eq(packingMaterialUse.materialId, roll.materialId))).for("update");
  if (use) {
    const extra = new Big(use.extraQuantity).plus(leftKg);
    const grams = new Big(use.shopperWeightGrams ?? film?.weightPerPack ?? 0);
    const lossShoppers = grams.gt(0) ? extra.times(1000).div(grams).round(0, Big.roundDown).toNumber() : use.lossShoppers;
    await tx.update(packingMaterialUse).set({
      usedQuantity: new Big(use.usedQuantity).plus(leftKg).toFixed(3), extraQuantity: extra.toFixed(3),
      extraCost: new Big(use.extraCost).plus(costLeft).toFixed(2), totalCost: new Big(use.totalCost).plus(costLeft).toFixed(2),
      ...(lossShoppers !== null && use.actualShoppers !== null ? { lossShoppers, expectedShoppers: use.actualShoppers + lossShoppers } : {}),
    }).where(eq(packingMaterialUse.id, use.id));
  }
  await tx.update(filmRolls).set({ status: "finished", remainingKg: "0", costCharged: roll.totalCost, finishedReceiptId: receipt.id, finishedAt: new Date() }).where(eq(filmRolls.id, roll.id));

  // The cost left goes to that packing's formats that used this film, in proportion to the film each used.
  const allocations = await tx.select().from(packagingAllocations).where(eq(packagingAllocations.packingReceiptId, receipt.id)).orderBy(packagingAllocations.id);
  const filmRows = allocations.length ? await tx.select().from(packagingMaterialsUsed)
    .where(and(inArray(packagingMaterialsUsed.packagingAllocationId, allocations.map(row => row.id)), eq(packagingMaterialsUsed.materialId, roll.materialId))) : [];
  const usedBy = allocations.map(allocation => ({ allocation, kg: filmRows.filter(row => row.packagingAllocationId === allocation.id).reduce((sum, row) => sum.plus(row.quantityUsed), new Big(0)) })).filter(item => item.kg.gt(0));
  const totalKg = usedBy.reduce((sum, item) => sum.plus(item.kg), new Big(0));
  // A packing always records the film it charged, so this only guards old rows.
  const shares = totalKg.gt(0) ? usedBy : allocations.slice(0, 1).map(allocation => ({ allocation, kg: new Big(1) }));
  const shareTotal = totalKg.gt(0) ? totalKg : new Big(1);
  await lockFinishedGoods(tx, roll.warehouseId, shares.map(item => item.allocation.recipeId));
  let running = new Big(0), assignedKg = new Big(0), assignedCost = new Big(0);
  for (const { allocation, kg } of shares) {
    running = running.plus(kg);
    const kgShare = leftKg.times(running).div(shareTotal).round(3).minus(assignedKg);
    const cost = costLeft.times(running).div(shareTotal).round(2).minus(assignedCost);
    assignedKg = assignedKg.plus(kgShare);
    assignedCost = assignedCost.plus(cost);
    const packagingCost = new Big(allocation.totalPackagingCost ?? 0).plus(cost);
    const productionCost = new Big(allocation.totalProductionCost ?? 0).plus(cost);
    const packs = allocation.actualPacksProduced ?? allocation.completedContainers ?? 0;
    const capacity = allocation.formatSnapshot?.containersPerCarton ?? 0;
    const perPack = packs > 0 ? productionCost.div(packs) : new Big(0);
    await tx.update(packagingAllocations).set({ totalPackagingCost: packagingCost.toFixed(2), totalProductionCost: productionCost.toFixed(2), actualCostPerPack: perPack.toFixed(4), actualCostPerCarton: perPack.times(capacity).toFixed(4) }).where(eq(packagingAllocations.id, allocation.id));
    await tx.insert(packagingMaterialsUsed).values({ packagingAllocationId: allocation.id, materialId: roll.materialId, lotId: roll.lotId, quantityUsed: kgShare.toFixed(3), costPerUnit: new Big(roll.costPerKg).toFixed(2), totalCost: cost.toFixed(2) });
    // Finished goods value takes the cost, like a packing that finishes a roll. With no packs left in stock there is nothing to revalue.
    const [stock] = await tx.select().from(finishedGoodsStock).where(and(eq(finishedGoodsStock.warehouseId, allocation.warehouseId), eq(finishedGoodsStock.recipeId, allocation.recipeId))).for("update");
    const effectiveCapacity = allocation.formatSnapshot?.usesCartons ? capacity : 0;
    const units = stock ? (stock.quantityCartons ?? 0) * effectiveCapacity + (stock.quantityContainers ?? 0) : 0;
    if (stock && units > 0 && cost.gt(0)) {
      const value = new Big(stock.totalInventoryValue ?? 0).plus(cost);
      const wac = value.div(units);
      await tx.update(finishedGoodsStock).set({ totalInventoryValue: value.toFixed(2), weightedAverageCostPerPack: wac.toFixed(4), weightedAverageCostPerCarton: wac.times(effectiveCapacity).toFixed(4), updatedAt: new Date() }).where(eq(finishedGoodsStock.id, stock.id));
      await tx.insert(wacHistory).values({ warehouseId: allocation.warehouseId, recipeId: allocation.recipeId, packagingAllocationId: allocation.id, wacPerPack: wac.toFixed(4), wacPerCarton: wac.times(effectiveCapacity).toFixed(4), totalUnits: units, totalInventoryValue: value.toFixed(2) });
    }
  }
  const description = `${actor.name} finished the ${film?.name ?? "film"} roll on batch ${last.batchId}'s packing. ${leftKg.toString()} kg left on it was recorded as loss, Rs ${costLeft.toFixed(2)}.`;
  const activity: LogActivityParams = { module: "manufacturing", action: "film_roll_finished_late", entityType: "film_roll", entityId: roll.id, entityLabel: film?.name, actorId: actor.id, actorName: actor.name, description, metadata: { receiptId: receipt.id, batchId: last.batchId, lossKg: leftKg.toFixed(3), cost: costLeft.toFixed(2) } };
  return { success: true as const, batchId: last.batchId, lossKg: leftKg.toFixed(3), activity };
}
