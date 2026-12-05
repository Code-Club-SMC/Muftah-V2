import { createServerFn } from "@tanstack/react-start";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { mixingProgressLogs, mixingRuns } from "@/db/schemas/production-schema";
import { logActivityQuiet } from "@/lib/activity-logger.server";
import { requireProductionWorkLogMiddleware } from "@/lib/middlewares";
import { hasPermission } from "@/lib/rbac";

const editMixingProgressSchema = z.object({
  mixingRunId: z.string().min(1, "Mixing batch ID is required"),
  logId: z.string().min(1, "Output entry is required"),
  quantityProduced: z.number().finite().positive("Quantity must be greater than 0"),
  reason: z.string().trim().min(1, "Enter why the output is being changed").max(500),
});

// Corrects one logged output entry while the batch is still in progress.
// The first value is kept so the change stays traceable.
export const editMixingProgressFn = createServerFn()
  .middleware([requireProductionWorkLogMiddleware])
  .inputValidator(editMixingProgressSchema)
  .handler(async ({ data, context }) => {
    if (Math.abs(data.quantityProduced * 1000 - Math.round(data.quantityProduced * 1000)) > 1e-6) {
      throw new Error("Mixing output supports up to three decimal places");
    }
    return await db.transaction(async (tx) => {
      const [mixingRun] = await tx.select().from(mixingRuns).where(eq(mixingRuns.id, data.mixingRunId)).for("update");
      if (!mixingRun) throw new Error("Mixing batch not found");
      if (mixingRun.operatorId !== context.session.user.id &&
          !hasPermission(context.authContext.permissions, "manufacturing.run.manage")) {
        throw new Error("This mixing batch is assigned to another operator");
      }
      if (mixingRun.status !== "in_progress") throw new Error("Output can only be changed while the batch is in progress");

      const [entry] = await tx.select().from(mixingProgressLogs)
        .where(and(eq(mixingProgressLogs.id, data.logId), eq(mixingProgressLogs.mixingRunId, mixingRun.id)))
        .for("update");
      if (!entry) throw new Error("Output entry not found");

      const newValue = data.quantityProduced.toFixed(3);
      await tx.update(mixingProgressLogs).set({
        quantityProduced: newValue,
        originalQuantityProduced: entry.originalQuantityProduced ?? entry.quantityProduced,
        editedById: context.session.user.id,
        editReason: data.reason,
        editedAt: new Date(),
      }).where(eq(mixingProgressLogs.id, entry.id));
      await tx.update(mixingRuns)
        .set({ actualBulkProduced: sql`actual_bulk_produced + (${newValue}::numeric - ${entry.quantityProduced}::numeric)` })
        .where(eq(mixingRuns.id, mixingRun.id));

      logActivityQuiet({
        module: "manufacturing",
        action: "updated",
        entityType: "mixing_run",
        entityLabel: mixingRun.batchId,
        actorId: context.authContext.session.user.id,
        actorName: context.authContext.session.user.name,
        description: `Changed output entry from ${entry.quantityProduced} to ${newValue} ${mixingRun.bulkUnit} for mixing batch ${mixingRun.batchId}: ${data.reason}`,
      });
      return { success: true };
    });
  });
