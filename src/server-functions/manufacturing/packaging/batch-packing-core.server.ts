import Big from "big.js";
import { createId } from "@paralleldrive/cuid2";
import { and, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import type { db } from "@/db";
import { batchPackingReceipts, formulas, mixingRuns, packagingAllocations, packagingMaterialsUsed, packingMaterialUse, packingFilmRolls, filmRolls, outsidePackMovements } from "@/db/schemas/production-schema";
import { finishedGoodsStock, inventoryAuditLog, packagingMaterials, recipePackaging, recipes, warehouses, wacHistory } from "@/db/schemas/inventory-schema";
import { cartons, adjustmentLog } from "@/db/schemas/manufacturing-schema";
import { calculatePackingLine, packingBulk, packingMaterialNeeds } from "@/lib/production/batch-packing";
import { lotPickSchema, materialLotPicksSchema } from "@/lib/inventory/material-lots";
import { listLotBalances, lockMaterialStock, takeLotPicks } from "@/lib/inventory/material-lots.server";
import { packagingUnit } from "@/lib/inventory/material-units";
import { PACKING_REASONS, POWDER_LOSS_REASONS, checkKgPieces, checkReason, checkTakenPieces, kgPiecesUse, piecesUse, reasonCodes } from "@/lib/production/material-use";
import { MAX_FILM_ROLLS, filmRollInputSchema, filmRollUse } from "@/lib/production/film-rolls";
import { rollLotPicks } from "@/lib/production/film-roll-lot";
import { lockFinishedGoods } from "@/lib/production/finished-goods-lock.server";
import { leftoverFor, leftoverTotals, type LeftoverTotals } from "@/lib/production/leftover-moves.server";
import { hasPermission } from "@/lib/rbac";
import { z } from "zod";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
// Counted packaging: taken is the count the operator took. It is always required.
// Film in KG: the rolls, roll 1 being the open roll on the machine when there is one. Film sends no picks:
// a new roll leaves stock whole, oldest stock first.
// KG packaging by count (byCount): taken is the whole pieces taken; their weight leaves stock, oldest stock first.
// It sends no picks and leaves any open roll of the same material on the machine.
export const packingMaterialUseSchema = materialLotPicksSchema.extend({
  picks: z.array(lotPickSchema).max(50),
  taken: z.string().trim().regex(/^(?:\d+(?:\.\d{1,3})?)?$/, "Use a number with up to 3 decimals").optional(),
  rolls: z.array(filmRollInputSchema).max(MAX_FILM_ROLLS).optional(),
  byCount: z.boolean().optional(),
  reason: z.enum(reasonCodes(PACKING_REASONS)).optional(),
  note: z.string().trim().max(500).optional(),
});
export const batchPackingSchema = z.object({
  mixingRunId: z.string().min(1), requestId: z.string().min(1).max(100), packedAt: z.coerce.date(),
  lines: z.array(z.object({ recipeId: z.string().min(1), fullCartons: z.number().int().nonnegative(), partialPacks: z.number().int().nonnegative(), loosePacks: z.number().int().nonnegative(), actualBulk: z.string().optional(), varianceReason: z.string().max(2000).optional() })).min(1).max(100),
  lossBulk: z.string(), lossReason: z.enum(reasonCodes(POWDER_LOSS_REASONS)).optional(), lossNote: z.string().trim().max(500).optional(),
  lotPicks: z.array(packingMaterialUseSchema).max(100),
});
export type BatchPackingInput = z.infer<typeof batchPackingSchema>;
export type PackingActor = { id: string; permissions: readonly string[] | Set<string> };
export function authorizePacking(actor: PackingActor, operatorId: string, read = false) {
  const manager = hasPermission(actor.permissions, "manufacturing.run.manage");
  const manufacturingReader = read && (hasPermission(actor.permissions, "manufacturing.run.read") || hasPermission(actor.permissions, "manufacturing.view"));
  if (manager || manufacturingReader) return;
  if (actor.id !== operatorId) throw new Error("This mixing batch is assigned to another operator");
  if (!hasPermission(actor.permissions, read ? "operator.run.read" : "operator.run.complete")) throw new Error(read ? "You do not have permission to read this batch" : "You do not have permission to record packing");
}
// Bulk already taken from each batch: reserved by packing (saved packs and legacy jobs), packing loss,
// and moved to other batches. Also returns the leftover totals it read. A fixed number of queries for any number of batches.
export async function bulkUsage(tx: Tx, runIds: string[]) {
  const usage = new Map<string, { used: Big; leftover: LeftoverTotals }>();
  if (!runIds.length) return usage;
  const reserved = await tx.select({ runId: packagingAllocations.mixingRunId, amount: sql<string>`sum(${packagingAllocations.allocatedBulkQuantity})` }).from(packagingAllocations)
    .where(and(inArray(packagingAllocations.mixingRunId, runIds), ne(packagingAllocations.status, "cancelled"))).groupBy(packagingAllocations.mixingRunId);
  const loss = await tx.select({ runId: batchPackingReceipts.mixingRunId, amount: sql<string>`sum(${batchPackingReceipts.lossBulk})` }).from(batchPackingReceipts)
    .where(inArray(batchPackingReceipts.mixingRunId, runIds)).groupBy(batchPackingReceipts.mixingRunId);
  const leftover = await leftoverTotals(tx, runIds);
  const amount = (rows: { runId: string; amount: string }[], runId: string) => rows.find((row) => row.runId === runId)?.amount ?? "0";
  for (const runId of runIds) {
    const moves = leftover.get(runId)!;
    usage.set(runId, { used: new Big(amount(reserved, runId)).plus(amount(loss, runId)).plus(moves.movedQty), leftover: moves });
  }
  return usage;
}
export async function bulkUsed(tx: Tx, runId: string) {
  return (await bulkUsage(tx, [runId])).get(runId)!.used;
}
// What is left to pack: produced plus leftover received, minus everything already used.
export async function packingAvailability(tx: Tx, run: typeof mixingRuns.$inferSelect) {
  const { used, leftover } = (await bulkUsage(tx, [run.id])).get(run.id)!;
  return new Big(run.actualBulkProduced ?? 0).plus(leftover.receivedQty).minus(used);
}
// Chemical cost for taking `bulk` more kg from a batch, split cumulatively so the batch cost always adds up.
// The pool is the batch's own cost and kg plus leftover received, minus legacy jobs that keep their own cost.
// Earlier packs and moves out are "prior". After batch produced goes up, prior may already hold more than
// its new share: this taking then costs 0 and later ones catch up.
export async function chemicalShare(tx: Tx, run: typeof mixingRuns.$inferSelect, bulk: Big) {
  const [legacy] = await tx.select({ bulk: sql<string>`coalesce(sum(${packagingAllocations.allocatedBulkQuantity}), 0)`, cost: sql<string>`coalesce(sum(${packagingAllocations.allocatedChemicalCost}), 0)` }).from(packagingAllocations).where(and(eq(packagingAllocations.mixingRunId, run.id), ne(packagingAllocations.status, "cancelled"), isNull(packagingAllocations.packingReceiptId)));
  const [prior] = await tx.select({ bulk: sql<string>`coalesce(sum(${batchPackingReceipts.bulkConsumed} + ${batchPackingReceipts.lossBulk}), 0)`, cost: sql<string>`coalesce(sum((${batchPackingReceipts.costAudit}->>'chemicalCost')::numeric), 0)` }).from(batchPackingReceipts).where(eq(batchPackingReceipts.mixingRunId, run.id));
  const leftover = await leftoverFor(tx, run.id);
  const remainingCost = new Big(run.totalChemicalCost ?? 0).plus(leftover.receivedCost).minus(legacy.cost);
  const remainingBulk = new Big(run.actualBulkProduced ?? 0).plus(leftover.receivedQty).minus(legacy.bulk);
  if (remainingCost.lt(0)) throw new Error("Existing packing cost reservations require reconciliation before recording packing");
  const priorBulk = new Big(prior.bulk).plus(leftover.movedQty);
  const priorCost = new Big(prior.cost).plus(leftover.movedCost);
  const owed = remainingCost.times(priorBulk.plus(bulk)).div(remainingBulk).round(2).minus(priorCost);
  return owed.lt(0) ? new Big(0) : owed;
}
export async function recordBatchPackingCore(tx: Tx, input: BatchPackingInput, actor: PackingActor) {
  const data = batchPackingSchema.parse(input);
  const [run] = await tx.select().from(mixingRuns).where(eq(mixingRuns.id, data.mixingRunId)).for("update");
  if (!run) throw new Error("Mixing batch not found");
  authorizePacking(actor, run.operatorId);
  const payload = JSON.stringify({ ...data, packedAt: data.packedAt.toISOString(), lines: [...data.lines].sort((a, b) => a.recipeId.localeCompare(b.recipeId)), lotPicks: [...data.lotPicks].sort((a, b) => a.materialId.localeCompare(b.materialId)) });
  const [existing] = await tx.select().from(batchPackingReceipts).where(and(eq(batchPackingReceipts.mixingRunId, run.id), eq(batchPackingReceipts.requestId, data.requestId)));
  if (existing) {
    if (existing.requestPayload !== payload || existing.actorId !== actor.id) throw new Error("This request ID was already used with different packing details");
    return { success: true as const, receiptId: existing.id, mixingRunId: run.id };
  }
  if (run.status !== "completed") throw new Error("Complete the mixing batch before recording packing");
  const [warehouse] = await tx.select().from(warehouses).where(eq(warehouses.id, run.warehouseId)).for("share");
  if (!warehouse?.isActive || warehouse.type !== "factory_floor") throw new Error("An active factory floor is required");
  const [formula] = await tx.select().from(formulas).where(eq(formulas.id, run.formulaId)).for("share");
  const ids = data.lines.map(line => line.recipeId);
  if (new Set(ids).size !== ids.length) throw new Error("Each packaging format may appear only once");
  const formats = await tx.select().from(recipes).where(inArray(recipes.id, ids)).orderBy(recipes.id).for("share");
  const prepared = [...data.lines].sort((a, b) => a.recipeId.localeCompare(b.recipeId)).map(line => {
    const format = formats.find(row => row.id === line.recipeId);
    if (!format?.isActive || format.formulaId !== run.formulaId || format.productId !== formula?.productId) throw new Error("Choose an active packaging format linked to this batch formula and product");
    const usesCartons = !!format.cartonPackagingId && (format.containersPerCarton ?? 0) > 0;
    return { line, format, quantity: calculatePackingLine(line, { ...format, containersPerCarton: format.containersPerCarton ?? 0, usesCartons }, run.bulkUnit) };
  });
  const consumed = prepared.reduce((total, item) => total.plus(item.quantity.actualBulk), new Big(0));
  const lossBulk = packingBulk(data.lossBulk, "Powder loss");
  if (new Big(lossBulk).gt(0)) {
    const error = checkReason(POWDER_LOSS_REASONS, data.lossReason, data.lossNote, "powder loss");
    if (error) throw new Error(error);
  }
  if (consumed.plus(lossBulk).gt(await packingAvailability(tx, run))) throw new Error("Packing and loss exceed the available batch bulk");
  const totalPacks = prepared.reduce((total, item) => total + item.quantity.totalPacks, 0);
  if (totalPacks > 2147483647) throw new Error("Total pack count exceeds the supported limit");
  const materials = await tx.select().from(packagingMaterials).orderBy(packagingMaterials.id).for("share");
  const extras = await tx.select().from(recipePackaging).where(inArray(recipePackaging.recipeId, ids)).orderBy(recipePackaging.id).for("share");
  const needs = packingMaterialNeeds(prepared.map(({ format, quantity }) => ({ formatId: format.id, containerPackagingId: format.containerPackagingId, cartonPackagingId: format.cartonPackagingId, totalPacks: quantity.totalPacks, physicalCartons: quantity.physicalCartons })), extras);
  const refs = [...needs.keys()].map(materialId => ({ materialType: "packaging" as const, materialId }));
  await lockMaterialStock(tx, [run.warehouseId], refs);
  // A material shared by two formats is split by how many each used; lots split the same way.
  // Shares are assigned cumulatively so quantities and cents add up to what each lot gave.
  const usageByFormat = new Map<string, { materialId: string; lotId: string; unitPrice: string; quantity: string; totalCost: string }[]>();
  const useRows: Omit<typeof packingMaterialUse.$inferInsert, "receiptId">[] = [];
  const rollRows: Omit<typeof packingFilmRolls.$inferInsert, "receiptId">[] = [];
  const newRolls: Omit<typeof filmRolls.$inferInsert, "openedReceiptId">[] = [];
  const rollUpdates: { id: string; remainingKg: string; costCharged: string; finished: boolean }[] = [];
  for (const [materialId, need] of [...needs].sort(([a], [b]) => a.localeCompare(b))) {
    const material = materials.find(row => row.id === materialId);
    if (!material) throw new Error("Packaging material not found");
    const unit = packagingUnit(material);
    const chosen = data.lotPicks.find(row => row.materialId === materialId);
    if (!chosen) throw new Error(`Pick lots for ${material.name}`);
    const needed = packingBulk(need.total.toString(), "Packaging material quantity");
    let used: string;
    let extra: Big;
    let taken: string | null = null;
    let film: ReturnType<typeof filmRollUse> | null = null;
    // Shoppers for the loss report: film, and KG packaging used by count.
    let shoppers: { expected: number; actual: number; loss: number } | null = null;
    let lostPieces = false;
    // What this packing is charged, per lot, before it is shared between formats.
    let picked: { lotId: string; quantity: string; unitPrice: string; totalCost: string }[];
    let extraCost = new Big(0);
    if (chosen.byCount && !material.measuredInKg) throw new Error(`${material.name} is counted already: it has no reel or count choice`);
    if (material.measuredInKg && !chosen.byCount) {
      // The film's open roll on this floor, if any, must be continued as roll 1. Its kg left can't be typed.
      const [open] = await tx.select().from(filmRolls)
        .where(and(eq(filmRolls.warehouseId, run.warehouseId), eq(filmRolls.materialId, materialId), eq(filmRolls.status, "open"))).for("update");
      const typedRolls = chosen.rolls ?? [];
      const carriedId = typedRolls[0]?.carriedRollId;
      if (open && !carriedId) throw new Error(`${material.name} has a roll on the machine with ${new Big(open.remainingKg).toString()} kg left. Continue it first.`);
      // The kg left the operator saw must still be the roll's kg left: another packing may have used it since.
      if (carriedId && (carriedId !== open?.id || !/^\d+(?:\.\d{1,3})?$/.test(typedRolls[0].weightKg) || !new Big(typedRolls[0].weightKg).eq(open.remainingKg)))
        throw new Error("The roll on the machine changed. Reload packing.");
      const rolls = typedRolls.map((roll, index) => (index === 0 && open ? { ...roll, weightKg: open.remainingKg } : roll));
      film = filmRollUse({ name: material.name, rolls, totalPacks: need.total.toNumber(), gramsPerPack: material.weightPerPack });
      shoppers = film.shoppers;
      used = film.chargedKg;
      extra = new Big(film.lossKg);
      picked = [];
      for (const roll of film.rolls) {
        let rollId: string, lotId: string, costPerKg: Big, costLeft: Big, charged = new Big(0);
        if (roll.carried) {
          rollId = open!.id; lotId = open!.lotId; costPerKg = new Big(open!.costPerKg);
          charged = new Big(open!.costCharged); costLeft = new Big(open!.totalCost).minus(charged);
        } else {
          // A new roll leaves stock whole, oldest stock first: an old lot's last kg go before a newer lot.
          const lots = rollLotPicks(await listLotBalances(tx, run.warehouseId, { materialType: "packaging", materialId }), roll.weightKg);
          if (!lots) throw new Error(`${material.name}: not enough stock for a ${new Big(roll.weightKg).toString()} kg roll. Check stock.`);
          const takenLots = await takeLotPicks(tx, { warehouseId: run.warehouseId, ref: { materialType: "packaging", materialId }, name: material.name, unit, required: roll.weightKg, picks: lots.map(lot => ({ lotId: lot.lotId, quantity: lot.take })), sourceType: "packing", sourceId: data.requestId, oldestFirst: true });
          const rollCost = takenLots.reduce((sum, lot) => sum.plus(lot.totalCost), new Big(0));
          rollId = createId(); lotId = takenLots[0].lotId; costLeft = rollCost;
          costPerKg = rollCost.div(roll.weightKg).round(4); // the same stored price every packing uses
          newRolls.push({ id: rollId, warehouseId: run.warehouseId, materialId, lotId, weightKg: roll.weightKg, remainingKg: roll.weightKg, costPerKg: costPerKg.toFixed(4), totalCost: rollCost.toFixed(2), costCharged: "0", status: "open" });
        }
        // A finished roll charges all its remaining cost; otherwise the film used, never more than is left.
        const usedCost = costPerKg.times(roll.filmUsedKg).round(2);
        const charge = roll.finished || usedCost.gt(costLeft) ? costLeft : usedCost;
        if (roll.finished && charge.gt(usedCost)) extraCost = extraCost.plus(charge.minus(usedCost));
        if (new Big(roll.chargedKg).gt(0) || charge.gt(0)) picked.push({ lotId, quantity: roll.chargedKg, unitPrice: costPerKg.toFixed(4), totalCost: charge.toFixed(2) });
        rollUpdates.push({ id: rollId, remainingKg: roll.leftKg, costCharged: charged.plus(charge).toFixed(2), finished: roll.finished });
        rollRows.push({ materialId, filmRollId: rollId, position: roll.position, weightKg: roll.weightKg, packs: roll.packs, filmUsedKg: roll.filmUsedKg, finished: roll.finished, lossKg: roll.lossKg });
      }
    } else if (material.measuredInKg) {
      // KG packaging by count: pieces times the grams of one pack leave stock, oldest stock first.
      const typed = chosen.taken ?? "";
      const errors = checkKgPieces({ name: material.name, needed, taken: typed, gramsPerPack: material.weightPerPack, reason: chosen.reason, note: chosen.note });
      if (errors.length) throw new Error(errors.join("; "));
      const pieces = kgPiecesUse({ needed, taken: typed, gramsPerPack: material.weightPerPack });
      taken = new Big(typed).toFixed(3);
      used = pieces.stockKg;
      extra = new Big(pieces.lossKg);
      lostPieces = new Big(pieces.loss).gt(0);
      const lots = rollLotPicks(await listLotBalances(tx, run.warehouseId, { materialType: "packaging", materialId }), used);
      if (!lots) throw new Error(`${material.name}: not enough stock for ${new Big(used).toString()} kg. Check stock.`);
      picked = await takeLotPicks(tx, { warehouseId: run.warehouseId, ref: { materialType: "packaging", materialId }, name: material.name, unit, required: used, picks: lots.map(lot => ({ lotId: lot.lotId, quantity: lot.take })), sourceType: "packing", sourceId: data.requestId, oldestFirst: true });
      const counted = picked.reduce((sum, lot) => sum.plus(lot.totalCost), new Big(0));
      extraCost = lostPieces ? counted.times(pieces.loss).div(pieces.fromStock).round(2) : new Big(0);
      shoppers = { expected: Number(pieces.fromStock), actual: Number(needed), loss: Number(pieces.loss) };
    } else {
      // Counted: above needed is loss. Below needed still takes the needed count, because the packs exist.
      const typed = chosen.taken ?? "";
      const errors = checkTakenPieces({ name: material.name, needed, taken: typed, reason: chosen.reason, note: chosen.note });
      if (errors.length) throw new Error(errors.join("; "));
      const pieces = piecesUse(needed, typed);
      taken = new Big(typed).toFixed(3);
      used = pieces.fromStock;
      extra = new Big(pieces.loss);
      lostPieces = extra.gt(0);
      picked = await takeLotPicks(tx, { warehouseId: run.warehouseId, ref: { materialType: "packaging", materialId }, name: material.name, unit, required: used, picks: chosen.picks, sourceType: "packing", sourceId: data.requestId, oldestFirst: true });
      // Cost of the loss: extra pieces, as a share of what left stock.
      const counted = picked.reduce((sum, lot) => sum.plus(lot.totalCost), new Big(0));
      extraCost = extra.gt(0) ? counted.times(extra).div(used).round(2) : new Big(0);
    }
    const totalCost = picked.reduce((sum, lot) => sum.plus(lot.totalCost), new Big(0));
    const lossReason = lostPieces;
    useRows.push({ materialId, measuredInKg: material.measuredInKg, neededQuantity: needed, usedQuantity: used, takenQuantity: taken, extraQuantity: extra.toFixed(3), extraCost: extraCost.toFixed(2), totalCost: totalCost.toFixed(2),
      reason: lossReason ? chosen.reason! : null, note: lossReason ? chosen.note || null : null,
      shopperWeightGrams: shoppers ? new Big(material.weightPerPack!).toFixed(3) : null, expectedShoppers: shoppers?.expected ?? null, actualShoppers: shoppers?.actual ?? null, lossShoppers: shoppers?.loss ?? null });
    for (const lot of picked) {
      let share = new Big(0);
      let assignedQuantity = new Big(0);
      let assignedCost = new Big(0);
      for (const { format } of prepared) {
        const used = need.byFormat.get(format.id);
        if (!used) continue;
        share = share.plus(used);
        const quantity = new Big(lot.quantity).times(share).div(need.total).round(3).minus(assignedQuantity);
        const totalCost = new Big(lot.totalCost).times(share).div(need.total).round(2).minus(assignedCost);
        assignedQuantity = assignedQuantity.plus(quantity);
        assignedCost = assignedCost.plus(totalCost);
        const rows = usageByFormat.get(format.id) ?? [];
        rows.push({ materialId, lotId: lot.lotId, unitPrice: lot.unitPrice, quantity: quantity.toFixed(3), totalCost: totalCost.toFixed(2) });
        usageByFormat.set(format.id, rows);
      }
    }
  }
  if (data.lotPicks.some(row => !needs.has(row.materialId))) throw new Error("Lots were picked for a material this packing does not use");
  await lockFinishedGoods(tx, run.warehouseId, ids);
  const chemicalTotal = await chemicalShare(tx, run, consumed.plus(lossBulk));
  const [receipt] = await tx.insert(batchPackingReceipts).values({ mixingRunId: run.id, requestId: data.requestId, requestPayload: payload, actorId: actor.id, packedAt: data.packedAt, bulkConsumed: consumed.toFixed(3), lossBulk, lossReasonCode: data.lossReason ?? null, lossReason: data.lossNote?.trim() || null, totalPacks, costAudit: { chemicalCost: chemicalTotal.toFixed(2), lossCostPolicy: "Loss chemical cost is absorbed by this receipt's outputs, apportioned by actual bulk consumed" } }).returning();
  if (useRows.length) await tx.insert(packingMaterialUse).values(useRows.map(row => ({ ...row, receiptId: receipt.id })));
  // The carried roll is updated first, so it is closed before a new roll opens (one open roll per film).
  // New rolls are then saved with their kg left and cost charged; lines link to them.
  const closing = (finished: boolean) => (finished ? { status: "finished", finishedReceiptId: receipt.id, finishedAt: new Date() } : {});
  for (const update of rollUpdates.filter(update => !newRolls.some(roll => roll.id === update.id))) {
    await tx.update(filmRolls).set({ remainingKg: update.remainingKg, costCharged: update.costCharged, ...closing(update.finished) }).where(eq(filmRolls.id, update.id));
  }
  if (newRolls.length) await tx.insert(filmRolls).values(newRolls.map(roll => {
    const update = rollUpdates.find(row => row.id === roll.id)!;
    return { ...roll, openedReceiptId: receipt.id, remainingKg: update.remainingKg, costCharged: update.costCharged, ...closing(update.finished) };
  }));
  if (rollRows.length) await tx.insert(packingFilmRolls).values(rollRows.map(row => ({ ...row, receiptId: receipt.id })));
  let assignedChemical = new Big(0);
  let assignedBulk = new Big(0);
  for (const item of prepared) {
    const { line, format, quantity } = item;
    assignedBulk = assignedBulk.plus(quantity.actualBulk);
    const chemicalCost = chemicalTotal.times(assignedBulk).div(consumed).round(2).minus(assignedChemical);
    assignedChemical = assignedChemical.plus(chemicalCost);
    const usage = usageByFormat.get(format.id) ?? [];
    const packagingCost = usage.reduce((total, row) => total.plus(row.totalCost), new Big(0));
    const cost = chemicalCost.plus(packagingCost);
    const perPack = cost.div(quantity.totalPacks);
    const capacity = format.containersPerCarton ?? 0;
    const [allocation] = await tx.insert(packagingAllocations).values({ mixingRunId: run.id, recipeId: format.id, warehouseId: run.warehouseId, operatorId: run.operatorId, initiatorId: actor.id, packingReceiptId: receipt.id, formatSnapshot: { id: format.id, name: format.name, fillAmount: format.fillAmount, fillUnit: format.fillUnit, containersPerCarton: capacity, usesCartons: !!format.cartonPackagingId }, fullCartonsRecorded: line.fullCartons, partialPacksRecorded: line.partialPacks, outsidePacksRecorded: line.loosePacks, nominalBulkRecorded: quantity.nominalBulk, varianceReason: line.varianceReason?.trim(), allocatedBulkQuantity: quantity.actualBulk, allocatedBulkUnit: run.bulkUnit, allocatedChemicalCost: chemicalCost.toFixed(2), targetContainers: quantity.totalPacks, targetCartons: line.fullCartons, targetLooseUnits: line.partialPacks + line.loosePacks, completedContainers: quantity.totalPacks, actualBulkConsumed: quantity.actualBulk, actualCartonsProduced: line.fullCartons, actualPacksProduced: quantity.totalPacks, actualLooseUnitsProduced: line.partialPacks + line.loosePacks, totalPackagingCost: packagingCost.toFixed(2), totalProductionCost: cost.toFixed(2), actualCostPerPack: perPack.toFixed(4), actualCostPerCarton: perPack.times(capacity).toFixed(4), status: "completed", startedAt: data.packedAt, completedAt: data.packedAt, closedBy: actor.id }).returning();
    for (const row of usage) {
      await tx.insert(packagingMaterialsUsed).values({ packagingAllocationId: allocation.id, materialId: row.materialId, lotId: row.lotId, quantityUsed: row.quantity, costPerUnit: row.unitPrice, totalCost: row.totalCost });
      await tx.insert(inventoryAuditLog).values({ warehouseId: run.warehouseId, materialType: "packaging", materialId: row.materialId, lotId: row.lotId, type: "debit", amount: row.quantity, reason: `Batch packing receipt ${receipt.id}`, performedById: actor.id, referenceId: receipt.id });
    }
    const cartonRows = Array.from({ length: line.fullCartons }, () => ({ recipeId: format.id, packagingAllocationId: allocation.id, warehouseId: run.warehouseId, sku: format.name, capacity, currentPacks: capacity, status: "COMPLETE" }));
    if (line.partialPacks) cartonRows.push({ recipeId: format.id, packagingAllocationId: allocation.id, warehouseId: run.warehouseId, sku: format.name, capacity, currentPacks: line.partialPacks, status: "PARTIAL" });
    if (cartonRows.length) {
      const created = await tx.insert(cartons).values(cartonRows).returning();
      await tx.insert(adjustmentLog).values(created.map(carton => ({ cartonId: carton.id, packagingAllocationId: allocation.id, sku: format.name, type: "PRODUCTION_RECEIPT", packsBefore: 0, delta: carton.currentPacks, packsAfter: carton.currentPacks, reason: `Batch packing receipt ${receipt.id}`, performedBy: actor.id })));
    }
    const [stock] = await tx.select().from(finishedGoodsStock).where(and(eq(finishedGoodsStock.warehouseId, run.warehouseId), eq(finishedGoodsStock.recipeId, format.id))).for("update");
    const effectiveCapacity = format.cartonPackagingId ? capacity : 0;
    const units = (stock?.quantityCartons ?? 0) * effectiveCapacity + (stock?.quantityContainers ?? 0) + quantity.totalPacks;
    const value = new Big(stock?.totalInventoryValue ?? 0).plus(cost);
    const wac = value.div(units);
    const stockValues = { quantityCartons: effectiveCapacity ? Math.floor(units / effectiveCapacity) : 0, quantityContainers: effectiveCapacity ? units % effectiveCapacity : units, quantityOutsidePacks: effectiveCapacity ? (stock?.quantityOutsidePacks ?? 0) + line.loosePacks : units, weightedAverageCostPerPack: wac.toFixed(4), weightedAverageCostPerCarton: wac.times(effectiveCapacity).toFixed(4), totalInventoryValue: value.toFixed(2), updatedAt: new Date() };
    if (stock) await tx.update(finishedGoodsStock).set(stockValues).where(eq(finishedGoodsStock.id, stock.id));
    else await tx.insert(finishedGoodsStock).values({ warehouseId: run.warehouseId, recipeId: format.id, ...stockValues });
    if (line.loosePacks) await tx.insert(outsidePackMovements).values({ warehouseId: run.warehouseId, recipeId: format.id, referenceId: receipt.id, type: "PRODUCTION_RECEIPT", delta: line.loosePacks, actorId: actor.id });
    await tx.insert(wacHistory).values({ warehouseId: run.warehouseId, recipeId: format.id, packagingAllocationId: allocation.id, wacPerPack: wac.toFixed(4), wacPerCarton: wac.times(effectiveCapacity).toFixed(4), totalUnits: units, totalInventoryValue: value.toFixed(2) });
    await tx.insert(inventoryAuditLog).values({ warehouseId: run.warehouseId, materialType: "finished", materialId: format.id, type: "credit", amount: String(quantity.totalPacks), reason: `Batch packing receipt ${receipt.id}; outside packs ${line.loosePacks}`, performedById: actor.id, referenceId: receipt.id });
  }
  return { success: true as const, receiptId: receipt.id, mixingRunId: run.id };
}
