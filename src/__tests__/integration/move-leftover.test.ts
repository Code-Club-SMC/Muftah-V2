import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { batchLeftoverMoves, batchPackingReceipts, mixingRuns } from "@/db/schemas/production-schema";
import { bulkUsed, packingAvailability } from "@/server-functions/manufacturing/packaging/batch-packing-core.server";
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
