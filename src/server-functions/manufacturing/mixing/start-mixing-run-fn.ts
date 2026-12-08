import { createServerFn } from "@tanstack/react-start";
import { logActivityQuiet } from "@/lib/activity-logger.server";
import { db } from "@/db";
import {
  formulas,
  mixingRuns,
  mixingMaterialsUsed,
} from "@/db/schemas/production-schema";
import {
  inventoryAuditLog,
  warehouses,
} from "@/db/schemas/inventory-schema";
import { requireManufacturingRunManageMiddleware } from "@/lib/middlewares";
import { eq, and } from "drizzle-orm";
import { z } from "zod";
import Big from "big.js";
import { loadMixingStockRequirements } from "@/lib/production/mixing-stock.server";
import { lotQuantity, materialLotPicksSchema } from "@/lib/inventory/material-lots";
import {
  lockMaterialStock,
  takeLotPicks,
} from "@/lib/inventory/material-lots.server";

const startMixingRunSchema = z.object({
  mixingRunId: z.string().min(1, "Mixing batch ID is required"),
  lotPicks: z.array(materialLotPicksSchema).max(100),
  // The batch size the operator is making. Left out, the scheduled target stays.
  targetBulkQuantity: z.string().trim().optional(),
});

function startTarget(value: string | undefined, scheduled: string) {
  if (value === undefined) return new Big(scheduled).toFixed(3);
  const target = new Big(lotQuantity(value, "Batch size"));
  if (target.lte(0)) throw new Error("Batch size must be more than zero");
  return target.toFixed(3);
}

export const startMixingRunFn = createServerFn({ method: "POST" })
  .middleware([requireManufacturingRunManageMiddleware])
  .inputValidator(startMixingRunSchema)
  .handler(async ({ data, context }) => {
    return await db.transaction(async (tx) => {
      const [mixingRun] = await tx
        .select()
        .from(mixingRuns)
        .where(eq(mixingRuns.id, data.mixingRunId))
        .for("update");

      if (!mixingRun) {
        throw new Error("Mixing batch not found");
      }

      if (mixingRun.status !== "scheduled") {
        throw new Error("Mixing batch must be in scheduled status to start");
      }

      const target = startTarget(data.targetBulkQuantity, mixingRun.targetBulkQuantity);

      const [formula] = await tx
        .select()
        .from(formulas)
        .where(eq(formulas.id, mixingRun.formulaId))
        .for("share");

      if (!formula || !formula.isActive) {
        throw new Error("Active mixing formula not found");
      }

      const factoryFloor = await tx.query.warehouses.findFirst({
        where: and(
          eq(warehouses.id, mixingRun.warehouseId),
          eq(warehouses.type, "factory_floor"),
          eq(warehouses.isActive, true),
        ),
      });

      if (!factoryFloor) {
        throw new Error(
          "Factory floor facility not found. Please create a facility with type 'factory_floor' first.",
        );
      }

      // The formula gives the chemicals; the operator may change each amount at start.
      // Lot balances are checked per pick, so a formula-level shortage check is not needed here.
      const { materials } = await loadMixingStockRequirements(
        tx,
        formula.id,
        factoryFloor.id,
      );

      const refs = materials.map((item) => ({
        materialType: "chemical" as const,
        materialId: item.chemicalId,
      }));
      if (new Set(data.lotPicks.map((row) => row.materialId)).size !== data.lotPicks.length)
        throw new Error("Each chemical can be picked only once");
      await lockMaterialStock(tx, [factoryFloor.id], refs);
      let totalChemicalCost = new Big(0);
      for (const item of materials) {
        const chosen = data.lotPicks.find(
          (row) => row.materialId === item.chemicalId,
        );
        if (!chosen) throw new Error(`Pick lots for ${item.name}`);
        const used = chosen.picks.reduce(
          (total, pick) => total.plus(pick.quantity),
          new Big(0),
        );
        if (used.lte(0))
          throw new Error(`${item.name}: amount must be more than zero`);
        const picked = await takeLotPicks(tx, {
          warehouseId: factoryFloor.id,
          ref: { materialType: "chemical", materialId: item.chemicalId },
          name: item.name,
          unit: item.unit,
          required: used.toFixed(3),
          picks: chosen.picks,
          sourceType: "mixing",
          sourceId: mixingRun.id,
          oldestFirst: true,
        });
        for (const row of picked) {
          totalChemicalCost = totalChemicalCost.plus(row.totalCost);
          await tx.insert(mixingMaterialsUsed).values({
            mixingRunId: mixingRun.id,
            chemicalId: item.chemicalId,
            lotId: row.lotId,
            quantityUsed: row.quantity,
            costPerUnit: row.unitPrice,
            totalCost: row.totalCost,
          });
          await tx.insert(inventoryAuditLog).values({
            warehouseId: factoryFloor.id,
            materialType: "chemical",
            materialId: item.chemicalId,
            lotId: row.lotId,
            type: "debit",
            amount: row.quantity,
            reason: `Mixing batch ${mixingRun.batchId} started`,
            performedById: context.session.user.id,
            referenceId: mixingRun.id,
          });
        }
      }
      const extra = data.lotPicks.find(
        (row) => !materials.some((item) => item.chemicalId === row.materialId),
      );
      if (extra)
        throw new Error(
          "Lots were picked for a chemical that is not in this formula",
        );

      await tx
        .update(mixingRuns)
        .set({
          status: "in_progress",
          actualStartDate: new Date(),
          targetBulkQuantity: target,
          totalChemicalCost: totalChemicalCost.toFixed(2),
        })
        .where(eq(mixingRuns.id, mixingRun.id));

      logActivityQuiet({
        module: "manufacturing",
        action: "updated",
        entityType: "mixing_run",
        entityLabel: mixingRun.batchId,
        actorId: context.authContext.session.user.id,
        actorName: context.authContext.session.user.name,
        description: new Big(target).eq(mixingRun.targetBulkQuantity)
          ? `Started mixing batch ${mixingRun.batchId} for mixing formula ${formula.name}`
          : `Started mixing batch ${mixingRun.batchId} for mixing formula ${formula.name} at ${new Big(target).toString()} ${mixingRun.bulkUnit} (scheduled ${new Big(mixingRun.targetBulkQuantity).toString()} ${mixingRun.bulkUnit})`,
      });

      return {
        success: true,
        mixingRun: {
          ...mixingRun,
          status: "in_progress" as const,
          actualStartDate: new Date(),
          targetBulkQuantity: target,
        },
      };
    });
  });
