import Big from "big.js";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { batchLeftoverMoves, batchPackingReceipts, formulas, mixingRuns, packagingAllocations } from "@/db/schemas/production-schema";
import { bulkUsed, chemicalShare, packingAvailability } from "@/server-functions/manufacturing/packaging/batch-packing-core.server";
import { moveLeftoverCore, undoLeftoverMoveCore } from "@/server-functions/manufacturing/packaging/move-leftover-core.server";
import { unpackedBulk } from "@/lib/production/unpacked-bulk.server";
import { user } from "@/db/schemas/auth-schema";
import { editBatchProducedCore } from "@/server-functions/manufacturing/mixing/edit-batch-produced-core.server";
import { fixture, record, type PackingFixture, type Tx } from "./batch-packing-fixture";

// A second batch of the same formula: 500 kg for 5500.
export async function secondBatch(tx: Tx, f: PackingFixture, values: Partial<typeof mixingRuns.$inferInsert> = {}) {
  const [run] = await tx.insert(mixingRuns).values({
    batchId: randomUUID(), formulaId: f.formula.id, warehouseId: f.warehouse.id, operatorId: f.actor.id,
    targetBulkQuantity: "500", actualBulkProduced: "500", totalChemicalCost: "5500", bulkUnit: "kg", status: "completed", ...values,
  }).returning();
  return run;
}
export const loose = (f: PackingFixture, mixingRunId: string, packs: number) => ({
  ...f.input, mixingRunId, requestId: randomUUID(), lines: [{ recipeId: f.formats[3].id, fullCartons: 0, partialPacks: 0, loosePacks: packs }],
});
const fresh = async (tx: Tx, id: string) => (await tx.select().from(mixingRuns).where(eq(mixingRuns.id, id)))[0];
const chemicalCosts = async (tx: Tx, id: string) =>
  (await tx.select().from(batchPackingReceipts).where(eq(batchPackingReceipts.mixingRunId, id)))
    .map((row) => (row.costAudit as { chemicalCost: string }).chemicalCost).sort((a, b) => Number(a) - Number(b));

describe.skipIf(!process.env.TEST_DATABASE_URL)("leftover in availability and cost", () => {
  it("adds received kg and cost to the receiver and takes moved kg from the giver", () => fixture(async (tx, f) => {
    const b = await secondBatch(tx, f);
    await tx.insert(batchLeftoverMoves).values({ fromMixingRunId: f.run.id, toMixingRunId: b.id, quantity: "2.000", chemicalCost: "20.00", receiverUsedAtMove: "0.000", reason: "No 2 kg pack", actorId: f.actor.id });
    expect((await packingAvailability(tx, await fresh(tx, f.run.id))).toFixed(3)).toBe("498.000");
    expect((await bulkUsed(tx, f.run.id)).toFixed(3)).toBe("2.000");
    expect((await packingAvailability(tx, await fresh(tx, b.id))).toFixed(3)).toBe("502.000");
    // B packs half of 502 kg: (5500 + 20) × 251 / 502 = 2760.
    await record(tx, loose(f, b.id, 251), f.actor);
    expect(await chemicalCosts(tx, b.id)).toEqual(["2760.00"]);
    // The rest of B takes the rest of B's cost plus the received cost.
    await record(tx, loose(f, b.id, 251), f.actor);
    expect(await chemicalCosts(tx, b.id)).toEqual(["2760.00", "2760.00"]);
  }));

  it("the database refuses bad moves on its own", async () => {
    const cases: [string, Partial<typeof batchLeftoverMoves.$inferInsert> & { sameBatch?: boolean }][] = [
      ["batch_leftover_moves_different_batches", { sameBatch: true }],
      ["batch_leftover_moves_positive_quantity", { quantity: "0" }],
      ["batch_leftover_moves_cost_not_negative", { chemicalCost: "-0.01" }],
      ["batch_leftover_moves_receiver_used_not_negative", { receiverUsedAtMove: "-1" }],
      ["batch_leftover_moves_undone_together", { undoneAt: new Date() }],
    ];
    for (const [constraint, { sameBatch, ...values }] of cases) {
      const error = await fixture(async (tx, f) => {
        const b = await secondBatch(tx, f);
        await tx.insert(batchLeftoverMoves).values({
          fromMixingRunId: f.run.id, toMixingRunId: sameBatch ? f.run.id : b.id, quantity: "2.000", chemicalCost: "20.00",
          receiverUsedAtMove: "0.000", reason: "x", actorId: f.actor.id, ...values,
        });
      }).then(() => null, (caught: { cause?: { constraint?: string } }) => caught);
      expect(error?.cause?.constraint).toBe(constraint);
    }
  });

  it("ignores undone moves", () => fixture(async (tx, f) => {
    const b = await secondBatch(tx, f);
    await tx.insert(batchLeftoverMoves).values({ fromMixingRunId: f.run.id, toMixingRunId: b.id, quantity: "2.000", chemicalCost: "20.00", receiverUsedAtMove: "0.000", reason: "x", actorId: f.actor.id, undoneAt: new Date(), undoneById: f.actor.id });
    expect((await packingAvailability(tx, await fresh(tx, f.run.id))).toFixed(3)).toBe("500.000");
    expect((await packingAvailability(tx, await fresh(tx, b.id))).toFixed(3)).toBe("500.000");
  }));

  it("does not let batch produced go below what was moved out", () => fixture(async (tx, f) => {
    const b = await secondBatch(tx, f);
    await record(tx, { ...f.input, requestId: randomUUID(), lines: [f.input.lines[0]] }, f.actor);
    await tx.insert(batchLeftoverMoves).values({ fromMixingRunId: f.run.id, toMixingRunId: b.id, quantity: "2.000", chemicalCost: "20.00", receiverUsedAtMove: "0.000", reason: "x", actorId: f.actor.id });
    const actor = { ...f.actor, name: "Packing actor" };
    await expect(editBatchProducedCore(tx, { mixingRunId: f.run.id, produced: "201.999", reason: "Re-weighed", shortfallReason: "spill" }, actor))
      .rejects.toThrow("202 kg is already packed. Batch produced can't be less than that.");
    // Received kg is not part of B's produced: B can go down to 0 used.
    await editBatchProducedCore(tx, { mixingRunId: b.id, produced: "1", reason: "Re-weighed", shortfallReason: "spill" }, actor);
    expect((await packingAvailability(tx, await fresh(tx, b.id))).toFixed(3)).toBe("3.000");
  }));
});

describe.skipIf(!process.env.TEST_DATABASE_URL)("move leftover", () => {
  const reason = "No 2 kg pack size";
  const as = (f: PackingFixture) => ({ ...f.actor, name: "Packing actor" });

  it("moves kg with its cost share and both batches still add up", () => fixture(async (tx, f) => {
    const b = await secondBatch(tx, f);
    // A: 200 kg packed for 5000 × 200 / 500 = 2000.
    await record(tx, { ...f.input, requestId: randomUUID(), lines: [f.input.lines[0]] }, f.actor);
    const result = await moveLeftoverCore(tx, { fromMixingRunId: f.run.id, toMixingRunId: b.id, quantity: "2", reason }, as(f));
    const [move] = await tx.select().from(batchLeftoverMoves).where(eq(batchLeftoverMoves.id, result.moveId));
    // 5000 × 202 / 500 − 2000 = 20.
    expect([move.quantity, move.chemicalCost, move.receiverUsedAtMove, move.reason, move.actorId]).toEqual(["2.000", "20.00", "0.000", reason, f.actor.id]);
    // A's batch produced and yield don't change.
    const a = await fresh(tx, f.run.id);
    expect([a.actualBulkProduced, a.totalChemicalCost]).toEqual(["500.000", "5000.00"]);
    // The rest of A (298 kg) takes 5000 − 2000 − 20 = 2980.
    await record(tx, loose(f, f.run.id, 298), f.actor);
    expect(await chemicalCosts(tx, f.run.id)).toEqual(["2000.00", "2980.00"]);
    // B packs all 502 kg for 5500 + 20.
    await record(tx, loose(f, b.id, 502), f.actor);
    expect(await chemicalCosts(tx, b.id)).toEqual(["5520.00"]);
    expect(result.activity.map((entry) => [entry.entityId, entry.action])).toEqual([[f.run.id, "leftover_moved"], [b.id, "leftover_received"]]);
    expect(result.activity[0].description).toContain(reason);
    expect(result.activity.every((entry) => entry.description.includes("Packing actor"))).toBe(true);
  }));

  it("lets a manager who is not the batch's operator move leftover", () => fixture(async (tx, f) => {
    const b = await secondBatch(tx, f);
    const id = randomUUID();
    await tx.insert(user).values({ id, name: "Manager", email: `${id}@test.invalid` });
    const result = await moveLeftoverCore(tx, { fromMixingRunId: f.run.id, toMixingRunId: b.id, quantity: "2", reason }, { id, name: "Manager", permissions: ["manufacturing.run.manage"] });
    const [move] = await tx.select().from(batchLeftoverMoves).where(eq(batchLeftoverMoves.id, result.moveId));
    expect(move.actorId).toBe(id);
    expect(result.activity[0].description).toContain("Manager");
  }));

  it("keeps factory floor unpacked bulk right for both batches, even while the receiver is mixing", () => fixture(async (tx, f) => {
    const b = await secondBatch(tx, f, { status: "in_progress", actualBulkProduced: "0", totalChemicalCost: null });
    const floor = async () => new Map((await unpackedBulk(tx, f.warehouse.id)).map((row) => [row.id, row.availableQuantity]));
    expect((await floor()).get(b.id)).toBeUndefined();
    const move = await moveLeftoverCore(tx, { fromMixingRunId: f.run.id, toMixingRunId: b.id, quantity: "2", reason }, as(f));
    expect([(await floor()).get(f.run.id), (await floor()).get(b.id)]).toEqual(["498", "2"]);
    await undoLeftoverMoveCore(tx, { moveId: move.moveId }, as(f));
    const after = await floor();
    expect([after.get(f.run.id), after.get(b.id)]).toEqual(["500", undefined]);
  }));

  it("can move into a batch that is still mixing", () => fixture(async (tx, f) => {
    const b = await secondBatch(tx, f, { status: "in_progress", actualBulkProduced: "0", totalChemicalCost: null });
    await moveLeftoverCore(tx, { fromMixingRunId: f.run.id, toMixingRunId: b.id, quantity: "2", reason }, as(f));
    await tx.update(mixingRuns).set({ status: "completed", actualBulkProduced: "500", totalChemicalCost: "5500" }).where(eq(mixingRuns.id, b.id));
    expect((await packingAvailability(tx, await fresh(tx, b.id))).toFixed(3)).toBe("502.000");
  }));

  it("passes leftover on again, A to B to C", () => fixture(async (tx, f) => {
    const b = await secondBatch(tx, f);
    const c = await secondBatch(tx, f);
    await moveLeftoverCore(tx, { fromMixingRunId: f.run.id, toMixingRunId: b.id, quantity: "2", reason }, as(f));
    await moveLeftoverCore(tx, { fromMixingRunId: b.id, toMixingRunId: c.id, quantity: "502", reason }, as(f));
    expect((await packingAvailability(tx, await fresh(tx, b.id))).toFixed(3)).toBe("0.000");
    expect((await packingAvailability(tx, await fresh(tx, c.id))).toFixed(3)).toBe("1002.000");
  }));

  it("checks formula, status, amount, reason, batch and permission", () => fixture(async (tx, f) => {
    const b = await secondBatch(tx, f);
    const move = (values: Partial<{ toMixingRunId: string; quantity: string; reason: string }>, actor = as(f)) =>
      moveLeftoverCore(tx, { fromMixingRunId: f.run.id, toMixingRunId: b.id, quantity: "2", reason, ...values }, actor);
    await expect(move({ reason: " " })).rejects.toThrow("Enter why the leftover is moving.");
    await expect(move({ toMixingRunId: f.run.id })).rejects.toThrow("Pick a different batch.");
    await expect(move({ quantity: "500.001" })).rejects.toThrow("Only 500 kg is left to pack.");
    await expect(move({ quantity: "0" })).rejects.toThrow("Enter more than 0 kg.");
    await expect(move({}, { id: "someone-else", name: "Other", permissions: ["operator.run.complete"] })).rejects.toThrow("assigned to another operator");
    await tx.update(mixingRuns).set({ status: "scheduled" }).where(eq(mixingRuns.id, b.id));
    await expect(move({})).rejects.toThrow("That batch is not mixing or complete.");
    const [otherFormula] = await tx.insert(formulas).values({ productId: f.product.id, name: randomUUID(), batchSize: "500", batchUnit: "kg" }).returning();
    const d = await secondBatch(tx, f, { formulaId: otherFormula.id });
    await expect(move({ toMixingRunId: d.id })).rejects.toThrow("Pick a batch of the same formula.");
    const otherFloor = await secondBatch(tx, f, { warehouseId: f.target.id });
    await expect(move({ toMixingRunId: otherFloor.id })).rejects.toThrow("Pick a batch on the same factory floor.");
    await tx.update(mixingRuns).set({ status: "in_progress" }).where(eq(mixingRuns.id, f.run.id));
    await expect(move({})).rejects.toThrow("Leftover can be moved only after mixing is complete.");
  }));

  it("undoes a move, and refuses once the receiver packed or moved after it", () => fixture(async (tx, f) => {
    const b = await secondBatch(tx, f);
    const first = await moveLeftoverCore(tx, { fromMixingRunId: f.run.id, toMixingRunId: b.id, quantity: "2", reason }, as(f));
    const undone = await undoLeftoverMoveCore(tx, { moveId: first.moveId }, as(f));
    expect((await packingAvailability(tx, await fresh(tx, f.run.id))).toFixed(3)).toBe("500.000");
    expect((await packingAvailability(tx, await fresh(tx, b.id))).toFixed(3)).toBe("500.000");
    const [row] = await tx.select().from(batchLeftoverMoves).where(eq(batchLeftoverMoves.id, first.moveId));
    expect([!!row.undoneAt, row.undoneById]).toEqual([true, f.actor.id]);
    expect(undone.activity.map((entry) => entry.action)).toEqual(["leftover_move_undone", "leftover_move_undone"]);
    expect(undone.activity.every((entry) => entry.description.includes("Packing actor") && entry.description.includes(reason))).toBe(true);
    await expect(undoLeftoverMoveCore(tx, { moveId: first.moveId }, as(f))).rejects.toThrow("This move is already undone.");

    const second = await moveLeftoverCore(tx, { fromMixingRunId: f.run.id, toMixingRunId: b.id, quantity: "2", reason }, as(f));
    await record(tx, loose(f, b.id, 1), f.actor);
    await expect(undoLeftoverMoveCore(tx, { moveId: second.moveId }, as(f)))
      .rejects.toThrow(`Batch ${b.batchId} already packed or moved bulk after this move. Move it back instead.`);
  }));

  it("refuses undo when the receiver made a packing job after the move, even if it was cancelled again", () => fixture(async (tx, f) => {
    const b = await secondBatch(tx, f);
    const move = await moveLeftoverCore(tx, { fromMixingRunId: f.run.id, toMixingRunId: b.id, quantity: "2", reason }, as(f));
    // Bulk used is back where it was, but a job was made after the move.
    await tx.insert(packagingAllocations).values({
      mixingRunId: b.id, recipeId: f.formats[3].id, warehouseId: f.warehouse.id, operatorId: f.actor.id, initiatorId: f.actor.id,
      allocatedBulkQuantity: "5.000", allocatedBulkUnit: "kg", allocatedChemicalCost: "55.00", targetContainers: 5, targetCartons: 0, targetLooseUnits: 5,
      status: "cancelled", createdAt: new Date(Date.now() + 60_000),
    });
    expect((await bulkUsed(tx, b.id)).toFixed(3)).toBe("0.000");
    await expect(undoLeftoverMoveCore(tx, { moveId: move.moveId }, as(f)))
      .rejects.toThrow(`Batch ${b.batchId} already packed or moved bulk after this move. Move it back instead.`);
  }));

  it("prices an old-style packing job with the received cost, so the batch still adds up", () => fixture(async (tx, f) => {
    const b = await secondBatch(tx, f);
    await moveLeftoverCore(tx, { fromMixingRunId: f.run.id, toMixingRunId: b.id, quantity: "2", reason }, as(f));
    // An old-style job for half of 502 kg takes (5500 + 20) × 251 / 502.
    const cost = await chemicalShare(tx, await fresh(tx, b.id), new Big("251"));
    expect(cost.toFixed(2)).toBe("2760.00");
    await tx.insert(packagingAllocations).values({
      mixingRunId: b.id, recipeId: f.formats[3].id, warehouseId: f.warehouse.id, operatorId: f.actor.id, initiatorId: f.actor.id,
      allocatedBulkQuantity: "251.000", allocatedBulkUnit: "kg", allocatedChemicalCost: cost.toFixed(2), targetContainers: 251, targetCartons: 0, targetLooseUnits: 251, status: "allocated",
    });
    // Packing the other half takes the rest: 5520 − 2760.
    await record(tx, loose(f, b.id, 251), f.actor);
    expect(await chemicalCosts(tx, b.id)).toEqual(["2760.00"]);
  }));
});
