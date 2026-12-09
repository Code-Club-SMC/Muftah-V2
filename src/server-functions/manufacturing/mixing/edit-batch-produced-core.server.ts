import Big from "big.js";
import { eq } from "drizzle-orm";
import { z } from "zod";
import type { db } from "@/db";
import { mixingOutputCorrections, mixingRuns } from "@/db/schemas/production-schema";
import type { LogActivityParams } from "@/lib/activity-logger.server";
import { MIXING_REASONS, checkReason, reasonCodes } from "@/lib/production/material-use";
import { authorizePacking, bulkUsed, type PackingActor } from "@/server-functions/manufacturing/packaging/batch-packing-core.server";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export const editBatchProducedSchema = z.object({
  mixingRunId: z.string().min(1),
  produced: z.string().trim().regex(/^\d+(?:\.\d{1,3})?$/, "Use a number with up to 3 decimals"),
  reason: z.string().trim().max(500),
  shortfallReason: z.enum(reasonCodes(MIXING_REASONS)).optional(),
  shortfallNote: z.string().trim().max(500).optional(),
});
export type EditBatchProducedInput = z.infer<typeof editBatchProducedSchema>;

// Changes a completed batch's produced amount. Above target has no limit.
// It can't go below what saved packing already used. Saved packs keep their cost:
// packing splits the batch cost over the produced amount cumulatively, so the next packing absorbs the change.
export async function editBatchProducedCore(tx: Tx, input: EditBatchProducedInput, actor: PackingActor & { name: string }) {
  const data = editBatchProducedSchema.parse(input);
  if (!data.reason) throw new Error("Enter why the amount is changing");
  const [run] = await tx.select().from(mixingRuns).where(eq(mixingRuns.id, data.mixingRunId)).for("update");
  if (!run) throw new Error("Mixing batch not found");
  authorizePacking(actor, run.operatorId);
  if (run.status !== "completed") throw new Error("Batch produced can be changed here only after mixing is complete");
  const produced = new Big(data.produced);
  if (produced.lte(0)) throw new Error("Batch produced must be more than 0");
  const previous = new Big(run.actualBulkProduced ?? 0);
  if (produced.eq(previous)) throw new Error("Enter a different amount");
  const used = await bulkUsed(tx, run.id);
  if (produced.lt(used)) throw new Error(`${used.toString()} ${run.bulkUnit} is already packed. Batch produced can't be less than that.`);
  const target = new Big(run.targetBulkQuantity);
  const yieldPercentage = produced.div(target).times(100).round(2, Big.roundHalfUp);
  if (yieldPercentage.gt("999.99")) throw new Error("Batch produced is more than 9.99 times the target. Check the amount.");
  const shortfall = produced.gte(target) ? new Big(0) : target.minus(produced);
  let shortfallReasonCode: string | null = null;
  let shortfallReason: string | null = null;
  if (shortfall.gt(0)) {
    if (data.shortfallReason || !run.shortfallReasonCode) {
      const error = checkReason(MIXING_REASONS, data.shortfallReason, data.shortfallNote, "a batch below target");
      if (error) throw new Error(error);
      shortfallReasonCode = data.shortfallReason!;
      shortfallReason = data.shortfallNote || null;
    } else {
      shortfallReasonCode = run.shortfallReasonCode;
      shortfallReason = run.shortfallReason;
    }
  }
  await tx.update(mixingRuns).set({
    actualBulkProduced: produced.toFixed(3),
    yieldPercentage: yieldPercentage.toFixed(2),
    shortfallQuantity: shortfall.toFixed(3),
    shortfallReasonCode,
    shortfallReason,
    chemicalCostPerUnit: new Big(run.totalChemicalCost ?? 0).div(produced).toFixed(4),
  }).where(eq(mixingRuns.id, run.id));
  await tx.insert(mixingOutputCorrections).values({ mixingRunId: run.id, previousQuantity: previous.toFixed(3), newQuantity: produced.toFixed(3), reason: data.reason, actorId: actor.id });
  const activity: LogActivityParams[] = [{
    module: "manufacturing", action: "updated", entityType: "mixing_run", entityId: run.id, entityLabel: run.batchId,
    actorId: actor.id, actorName: actor.name,
    description: `Changed batch produced from ${previous.toFixed(3)} to ${produced.toFixed(3)} ${run.bulkUnit} for mixing batch ${run.batchId}: ${data.reason}`,
  }];
  return { success: true as const, mixingRunId: run.id, produced: produced.toFixed(3), activity };
}
