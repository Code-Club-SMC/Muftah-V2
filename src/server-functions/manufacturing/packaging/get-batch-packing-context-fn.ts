import { createServerFn } from "@tanstack/react-start";
import { and, asc, desc, eq, inArray, isNull, ne, or } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";
import { db } from "@/db";
import { batchLeftoverMoves, batchPackingReceipts, filmRolls, formulas, mixingOutputCorrections, mixingRuns, packagingAllocations, packingFilmRolls } from "@/db/schemas/production-schema";
import { user } from "@/db/schemas/auth-schema";
import { packagingMaterials, recipePackaging, recipes } from "@/db/schemas/inventory-schema";
import { requireAuthMiddleware } from "@/lib/middlewares";
import { authorizePacking, bulkUsed, packingAvailability } from "./batch-packing-core.server";
import { undoableMoves } from "./move-leftover-core.server";
import { hasPermission } from "@/lib/rbac";
import { summarizePackingCosts } from "@/lib/production/cost-summary";

export const getBatchPackingContextFn = createServerFn()
  .middleware([requireAuthMiddleware])
  .inputValidator(z.object({ mixingRunId: z.string().min(1) }))
  .handler(({ data, context }) => db.transaction(async tx => {
    // Shared batch lock makes availability, receipts and request state one snapshot.
    const [run] = await tx.select().from(mixingRuns).where(eq(mixingRuns.id, data.mixingRunId)).for("share");
    if (!run) throw new Error("Mixing batch not found");
    const actor = { id: context.session.user.id, permissions: context.authContext.permissions };
    authorizePacking(actor, run.operatorId, true);
    const seesCosts = hasPermission(actor.permissions, "manufacturing.run.manage") || hasPermission(actor.permissions, "manufacturing.run.read") || hasPermission(actor.permissions, "manufacturing.view");
    let canRecord = run.status === "completed";
    try { authorizePacking(actor, run.operatorId); } catch { canRecord = false; }
    const [formula] = await tx.select().from(formulas).where(eq(formulas.id, run.formulaId));
    const formats = await tx.select().from(recipes).where(and(eq(recipes.formulaId, run.formulaId), eq(recipes.productId, formula.productId), eq(recipes.isActive, true), isNull(recipes.replacedById))).orderBy(recipes.name);
    const receipts = await tx.select().from(batchPackingReceipts).where(eq(batchPackingReceipts.mixingRunId, run.id)).orderBy(desc(batchPackingReceipts.recordedAt));
    const allocations = await tx.select().from(packagingAllocations).where(eq(packagingAllocations.mixingRunId, run.id));
    const rolls = receipts.length ? await tx.select({
      receiptId: packingFilmRolls.receiptId, material: packagingMaterials.name, position: packingFilmRolls.position,
      weightKg: packingFilmRolls.weightKg, packs: packingFilmRolls.packs, filmUsedKg: packingFilmRolls.filmUsedKg,
      finished: packingFilmRolls.finished, lossKg: packingFilmRolls.lossKg,
    }).from(packingFilmRolls)
      .innerJoin(packagingMaterials, eq(packagingMaterials.id, packingFilmRolls.materialId))
      .where(inArray(packingFilmRolls.receiptId, receipts.map(receipt => receipt.id)))
      .orderBy(asc(packagingMaterials.name), asc(packingFilmRolls.position)) : [];
    const extras = formats.length ? await tx.select().from(recipePackaging).where(inArray(recipePackaging.recipeId, formats.map(format => format.id))) : [];
    const materials = await tx.select({ id: packagingMaterials.id, name: packagingMaterials.name, measuredInKg: packagingMaterials.measuredInKg, weightPerPack: packagingMaterials.weightPerPack }).from(packagingMaterials);
    const available = await packingAvailability(tx, run);
    const changes = await tx.select({ previous: mixingOutputCorrections.previousQuantity, next: mixingOutputCorrections.newQuantity, reason: mixingOutputCorrections.reason, by: user.name, at: mixingOutputCorrections.createdAt })
      .from(mixingOutputCorrections).innerJoin(user, eq(user.id, mixingOutputCorrections.actorId))
      .where(eq(mixingOutputCorrections.mixingRunId, run.id)).orderBy(desc(mixingOutputCorrections.createdAt)).limit(5);
    const toRun = alias(mixingRuns, "to_run");
    const fromRun = alias(mixingRuns, "from_run");
    const undoneBy = alias(user, "undone_by");
    const outRows = await tx.select({ move: batchLeftoverMoves, toBatchId: toRun.batchId, by: user.name, undoneBy: undoneBy.name })
      .from(batchLeftoverMoves).innerJoin(toRun, eq(toRun.id, batchLeftoverMoves.toMixingRunId)).innerJoin(user, eq(user.id, batchLeftoverMoves.actorId)).leftJoin(undoneBy, eq(undoneBy.id, batchLeftoverMoves.undoneById))
      .where(eq(batchLeftoverMoves.fromMixingRunId, run.id)).orderBy(desc(batchLeftoverMoves.createdAt));
    // Same rule as undo: the receiver has packed and moved nothing since the move.
    const undoable = canRecord ? await undoableMoves(tx, outRows.map((row) => row.move)) : new Set<string>();
    const leftoverOut = outRows.map((row) => ({ id: row.move.id, toBatchId: row.toBatchId, quantity: row.move.quantity, reason: row.move.reason, by: row.by, undoneBy: row.undoneBy, canUndo: undoable.has(row.move.id) }));
    const leftoverIn = await tx.select({ id: batchLeftoverMoves.id, fromBatchId: fromRun.batchId, quantity: batchLeftoverMoves.quantity, reason: batchLeftoverMoves.reason, by: user.name })
      .from(batchLeftoverMoves).innerJoin(fromRun, eq(fromRun.id, batchLeftoverMoves.fromMixingRunId)).innerJoin(user, eq(user.id, batchLeftoverMoves.actorId))
      .where(and(eq(batchLeftoverMoves.toMixingRunId, run.id), isNull(batchLeftoverMoves.undoneAt))).orderBy(desc(batchLeftoverMoves.createdAt));
    const targets = canRecord ? await tx.select({ id: mixingRuns.id, batchId: mixingRuns.batchId, status: mixingRuns.status }).from(mixingRuns)
      .where(and(eq(mixingRuns.formulaId, run.formulaId), eq(mixingRuns.warehouseId, run.warehouseId), ne(mixingRuns.id, run.id), or(eq(mixingRuns.status, "in_progress"), eq(mixingRuns.status, "completed"))))
      .orderBy(desc(mixingRuns.createdAt)).limit(50) : [];
    // Film rolls on the machine for this floor: the next packing of each film continues its roll.
    const opener = alias(batchPackingReceipts, "opener");
    const openerRun = alias(mixingRuns, "opener_run");
    const openRolls = await tx.select({ id: filmRolls.id, materialId: filmRolls.materialId, weightKg: filmRolls.weightKg, remainingKg: filmRolls.remainingKg, batchId: openerRun.batchId, openedAt: filmRolls.openedAt })
      .from(filmRolls)
      .innerJoin(opener, eq(opener.id, filmRolls.openedReceiptId))
      .innerJoin(openerRun, eq(openerRun.id, opener.mixingRunId))
      .where(and(eq(filmRolls.warehouseId, run.warehouseId), eq(filmRolls.status, "open")));
    // The batch of the last packing that used each roll: a roll used up there but not finished is finished on it.
    const lastUses = openRolls.length ? await tx.select({ rollId: packingFilmRolls.filmRollId, batchId: mixingRuns.batchId })
      .from(packingFilmRolls)
      .innerJoin(batchPackingReceipts, eq(batchPackingReceipts.id, packingFilmRolls.receiptId))
      .innerJoin(mixingRuns, eq(mixingRuns.id, batchPackingReceipts.mixingRunId))
      .where(inArray(packingFilmRolls.filmRollId, openRolls.map(roll => roll.id)))
      .orderBy(desc(packingFilmRolls.createdAt), desc(packingFilmRolls.position)) : [];
    return {
      leftover: { out: leftoverOut, in: leftoverIn, targets },
      warehouseId: run.warehouseId,
      formatMaterials: formats.map(format => ({ formatId: format.id, containerPackagingId: format.containerPackagingId, cartonPackagingId: format.cartonPackagingId })),
      extras: extras.map(row => ({ recipeId: row.recipeId, packagingMaterialId: row.packagingMaterialId, quantityPerContainer: row.quantityPerContainer, usageBasis: row.usageBasis })),
      materials,
      batch: { id: run.id, batchId: run.batchId, formulaName: formula.name, bulkUnit: run.bulkUnit, producedBulk: run.actualBulkProduced ?? "0.000", availableBulk: available.toFixed(3), canRecord,
        targetBulk: run.targetBulkQuantity,
        packedBulk: (await bulkUsed(tx, run.id)).toFixed(3),
        hasShortfallReason: !!run.shortfallReasonCode,
      },
      producedChanges: changes,
      openRolls: openRolls.map(roll => ({ ...roll, lastBatchId: lastUses.find(use => use.rollId === roll.id)?.batchId ?? roll.batchId })),
      formats: formats.map(format => ({ id: format.id, name: format.name, fillAmount: format.fillAmount ?? "0", fillUnit: format.fillUnit ?? "", containersPerCarton: format.containersPerCarton ?? 0, usesCartons: !!format.cartonPackagingId && (format.containersPerCarton ?? 0) > 0 })),
      receipts: receipts.map(receipt => {
        const receiptAllocations = allocations.filter(allocation => allocation.packingReceiptId === receipt.id);
        return {
          id: receipt.id, requestId: receipt.requestId, recordedAt: receipt.recordedAt,
          totalPacks: receipt.totalPacks, bulkConsumed: receipt.bulkConsumed, lossBulk: receipt.lossBulk,
          filmRolls: rolls.filter(roll => roll.receiptId === receipt.id).map(({ receiptId: _receiptId, ...roll }) => roll),
          costs: seesCosts ? summarizePackingCosts(receiptAllocations) : null,
          lines: receiptAllocations.map(allocation => ({
            name: (allocation.formatSnapshot as { name: string }).name,
            fullCartons: allocation.fullCartonsRecorded ?? 0, partialPacks: allocation.partialPacksRecorded ?? 0,
            loosePacks: allocation.outsidePacksRecorded ?? 0, totalPacks: allocation.actualPacksProduced ?? 0,
            nominalBulk: allocation.nominalBulkRecorded ?? "0.000", actualBulk: allocation.actualBulkConsumed ?? "0.000",
            costs: seesCosts ? {
              chemicalCost: allocation.allocatedChemicalCost, packagingCost: allocation.totalPackagingCost ?? "0.00",
              totalCost: allocation.totalProductionCost ?? "0.00", costPerPack: allocation.actualCostPerPack ?? "0.0000",
            } : null,
          })),
        };
      }),
      legacyOpenJobs: allocations.filter(allocation => !allocation.packingReceiptId && ["allocated", "in_progress"].includes(allocation.status)).length,
    };
  }));

export const getBatchPackingRequestFn = createServerFn()
  .middleware([requireAuthMiddleware])
  .inputValidator(z.object({ mixingRunId: z.string().min(1), requestId: z.string().min(1) }))
  .handler(({ data, context }) => db.transaction(async tx => {
    const [run] = await tx.select().from(mixingRuns).where(eq(mixingRuns.id, data.mixingRunId)).for("share");
    if (!run) throw new Error("Mixing batch not found");
    authorizePacking({ id: context.session.user.id, permissions: context.authContext.permissions }, run.operatorId, true);
    const [receipt] = await tx.select().from(batchPackingReceipts).where(and(eq(batchPackingReceipts.mixingRunId, run.id), eq(batchPackingReceipts.requestId, data.requestId)));
    return receipt ? { status: "posted" as const, receiptId: receipt.id } : { status: "not_found" as const };
  }));
