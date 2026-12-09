import Big from "big.js";
import { and, count, eq, gt, inArray } from "drizzle-orm";
import { z } from "zod";
import type { db } from "@/db";
import { batchLeftoverMoves, batchPackingReceipts, mixingRuns, packagingAllocations } from "@/db/schemas/production-schema";
import type { LogActivityParams } from "@/lib/activity-logger.server";
import { authorizePacking, bulkUsed, chemicalShare, packingAvailability, type PackingActor } from "./batch-packing-core.server";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Actor = PackingActor & { name: string };

export const moveLeftoverSchema = z.object({
  fromMixingRunId: z.string().min(1),
  toMixingRunId: z.string().min(1),
  quantity: z.string().trim().regex(/^\d+(?:\.\d{1,3})?$/, "Use a number with up to 3 decimals"),
  reason: z.string().trim().max(500),
});
export const undoLeftoverMoveSchema = z.object({ moveId: z.string().min(1) });

// Both batch rows, locked in id order so two moves between the same batches can't deadlock.
async function lockPair(tx: Tx, fromId: string, toId: string) {
  const rows = await tx.select().from(mixingRuns).where(inArray(mixingRuns.id, [fromId, toId])).orderBy(mixingRuns.id).for("update");
  const from = rows.find((row) => row.id === fromId);
  const to = rows.find((row) => row.id === toId);
  if (!from || !to) throw new Error("Mixing batch not found");
  return { from, to };
}

// True while the receiving batch has packed nothing, made no packing job and moved nothing out since the move.
// Its bulk used must also be unchanged, which catches anything saved in the same instant as the move.
export async function receiverUntouched(tx: Tx, move: typeof batchLeftoverMoves.$inferSelect) {
  const runId = move.toMixingRunId;
  if (!(await bulkUsed(tx, runId)).eq(move.receiverUsedAtMove)) return false;
  const [packed] = await tx.select({ n: count() }).from(batchPackingReceipts).where(and(eq(batchPackingReceipts.mixingRunId, runId), gt(batchPackingReceipts.recordedAt, move.createdAt)));
  const [jobs] = await tx.select({ n: count() }).from(packagingAllocations).where(and(eq(packagingAllocations.mixingRunId, runId), gt(packagingAllocations.createdAt, move.createdAt)));
  const [movedOn] = await tx.select({ n: count() }).from(batchLeftoverMoves).where(and(eq(batchLeftoverMoves.fromMixingRunId, runId), gt(batchLeftoverMoves.createdAt, move.createdAt)));
  return packed.n + jobs.n + movedOn.n === 0;
}

const entry = (actor: Actor, run: typeof mixingRuns.$inferSelect, action: string, description: string): LogActivityParams => ({
  module: "manufacturing", action, entityType: "mixing_run", entityId: run.id, entityLabel: run.batchId,
  actorId: actor.id, actorName: actor.name, description,
});

// Moves leftover bulk from a completed batch to another batch of the same formula that is mixing or complete.
// The kg leaves the giver like packing and takes its cumulative share of the giver's chemical cost.
// Batch produced, yield and mixing cost of both batches stay as they are.
export async function moveLeftoverCore(tx: Tx, input: z.infer<typeof moveLeftoverSchema>, actor: Actor) {
  const data = moveLeftoverSchema.parse(input);
  if (!data.reason) throw new Error("Enter why the leftover is moving.");
  if (data.fromMixingRunId === data.toMixingRunId) throw new Error("Pick a different batch.");
  const { from, to } = await lockPair(tx, data.fromMixingRunId, data.toMixingRunId);
  authorizePacking(actor, from.operatorId);
  if (from.status !== "completed") throw new Error("Leftover can be moved only after mixing is complete.");
  if (to.formulaId !== from.formulaId || to.bulkUnit !== from.bulkUnit) throw new Error("Pick a batch of the same formula.");
  if (to.status !== "in_progress" && to.status !== "completed") throw new Error("That batch is not mixing or complete.");
  if (to.warehouseId !== from.warehouseId) throw new Error("Pick a batch on the same factory floor.");
  const quantity = new Big(data.quantity);
  if (quantity.lte(0)) throw new Error(`Enter more than 0 ${from.bulkUnit}.`);
  const available = await packingAvailability(tx, from);
  if (quantity.gt(available)) throw new Error(`Only ${available.toString()} ${from.bulkUnit} is left to pack.`);
  const chemicalCost = await chemicalShare(tx, from, quantity);
  const [move] = await tx.insert(batchLeftoverMoves).values({
    fromMixingRunId: from.id, toMixingRunId: to.id, quantity: quantity.toFixed(3), chemicalCost: chemicalCost.toFixed(2),
    receiverUsedAtMove: (await bulkUsed(tx, to.id)).toFixed(3), reason: data.reason, actorId: actor.id,
  }).returning();
  const kg = `${quantity.toString()} ${from.bulkUnit}`;
  return {
    success: true as const, moveId: move.id, fromMixingRunId: from.id, toMixingRunId: to.id,
    activity: [
      entry(actor, from, "leftover_moved", `${actor.name} moved ${kg} leftover from batch ${from.batchId} to batch ${to.batchId}: ${data.reason}`),
      entry(actor, to, "leftover_received", `Batch ${to.batchId} received ${kg} leftover from batch ${from.batchId}, moved by ${actor.name}: ${data.reason}`),
    ],
  };
}

// Undoes a move while the receiver has packed and moved nothing since it arrived.
export async function undoLeftoverMoveCore(tx: Tx, input: z.infer<typeof undoLeftoverMoveSchema>, actor: Actor) {
  const data = undoLeftoverMoveSchema.parse(input);
  const [found] = await tx.select().from(batchLeftoverMoves).where(eq(batchLeftoverMoves.id, data.moveId));
  if (!found) throw new Error("Move not found.");
  const { from, to } = await lockPair(tx, found.fromMixingRunId, found.toMixingRunId);
  const [move] = await tx.select().from(batchLeftoverMoves).where(eq(batchLeftoverMoves.id, data.moveId)).for("update");
  authorizePacking(actor, from.operatorId);
  if (move.undoneAt) throw new Error("This move is already undone.");
  if (!(await receiverUntouched(tx, move))) throw new Error(`Batch ${to.batchId} already packed or moved bulk after this move. Move it back instead.`);
  await tx.update(batchLeftoverMoves).set({ undoneAt: new Date(), undoneById: actor.id }).where(eq(batchLeftoverMoves.id, move.id));
  const kg = `${new Big(move.quantity).toString()} ${from.bulkUnit}`;
  const description = `${actor.name} undid moving ${kg} leftover from batch ${from.batchId} to batch ${to.batchId}. It was moved because: ${move.reason}`;
  return {
    success: true as const, fromMixingRunId: from.id, toMixingRunId: to.id,
    activity: [entry(actor, from, "leftover_move_undone", description), entry(actor, to, "leftover_move_undone", description)],
  };
}
