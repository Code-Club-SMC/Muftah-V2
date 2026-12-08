import { createServerFn } from "@tanstack/react-start";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { formulas, mixingRuns } from "@/db/schemas/production-schema";
import { requireManufacturingRunManageMiddleware } from "@/lib/middlewares";
import { loadMixingStockRequirements } from "@/lib/production/mixing-stock.server";

// The chemicals and amounts a scheduled batch takes, so the operator can pick lots before starting.
export const getMixingStartRequirementsFn = createServerFn()
  .middleware([requireManufacturingRunManageMiddleware])
  .inputValidator(z.object({ mixingRunId: z.string().min(1) }))
  .handler(({ data }) =>
    db.transaction(async (tx) => {
      const [run] = await tx.select().from(mixingRuns).where(eq(mixingRuns.id, data.mixingRunId));
      if (!run) throw new Error("Mixing batch not found");
      const [formula] = await tx.select({ batchSize: formulas.batchSize }).from(formulas).where(eq(formulas.id, run.formulaId));
      if (!formula) throw new Error("Mixing formula not found");
      const { materials } = await loadMixingStockRequirements(tx, run.formulaId, run.warehouseId);
      return {
        warehouseId: run.warehouseId,
        // Ingredient amounts are for this size; the dialog scales them from here.
        formulaBatchSize: String(formula.batchSize),
        bulkUnit: run.bulkUnit,
        materials: materials.map(({ chemicalId, name, unit, quantity }) => ({ chemicalId, name, unit, quantity })),
      };
    }),
  );
