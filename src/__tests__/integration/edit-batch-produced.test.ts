import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { batchPackingReceipts, mixingOutputCorrections, mixingRuns } from "@/db/schemas/production-schema";
import { editBatchProducedCore } from "@/server-functions/manufacturing/mixing/edit-batch-produced-core.server";
import { fixture, record } from "./batch-packing-fixture";

const reason = "Re-weighed the hopper";

describe.skipIf(!process.env.TEST_DATABASE_URL)("edit batch produced", () => {
  it("goes above target with no shortfall and updates cost per kg and yield", () => fixture(async (tx, f) => {
    const actor = { ...f.actor, name: "Packing actor" };
    await editBatchProducedCore(tx, { mixingRunId: f.run.id, produced: "505", reason }, actor);
    const [run] = await tx.select().from(mixingRuns).where(eq(mixingRuns.id, f.run.id));
    expect([run.actualBulkProduced, run.yieldPercentage, run.shortfallQuantity, run.chemicalCostPerUnit]).toEqual(["505.000", "101.00", "0.000", "9.9010"]);
    const history = await tx.select().from(mixingOutputCorrections).where(eq(mixingOutputCorrections.mixingRunId, f.run.id));
    expect(history.map((row) => [row.previousQuantity, row.newQuantity, row.reason, row.actorId])).toEqual([["500.000", "505.000", reason, f.actor.id]]);
  }));

  it("needs a reason, and a shortfall reason when going below target", () => fixture(async (tx, f) => {
    const actor = { ...f.actor, name: "Packing actor" };
    await expect(editBatchProducedCore(tx, { mixingRunId: f.run.id, produced: "505", reason: " " }, actor)).rejects.toThrow("Enter why the amount is changing");
    await expect(editBatchProducedCore(tx, { mixingRunId: f.run.id, produced: "460", reason }, actor)).rejects.toThrow("Pick a reason for a batch below target");
    await editBatchProducedCore(tx, { mixingRunId: f.run.id, produced: "460", reason, shortfallReason: "spill" }, actor);
    const [run] = await tx.select().from(mixingRuns).where(eq(mixingRuns.id, f.run.id));
    expect([run.actualBulkProduced, run.shortfallQuantity, run.shortfallReasonCode, run.yieldPercentage]).toEqual(["460.000", "40.000", "spill", "92.00"]);
    // Back above target clears the shortfall.
    await editBatchProducedCore(tx, { mixingRunId: f.run.id, produced: "500", reason }, actor);
    const [after] = await tx.select().from(mixingRuns).where(eq(mixingRuns.id, f.run.id));
    expect([after.shortfallQuantity, after.shortfallReasonCode]).toEqual(["0.000", null]);
  }));

  it("can't go below what is already packed", () => fixture(async (tx, f) => {
    const actor = { ...f.actor, name: "Packing actor" };
    // 20 cartons × 40 × 250 g = 200 kg packed.
    await record(tx, { ...f.input, lines: [f.input.lines[0]] }, f.actor);
    await expect(editBatchProducedCore(tx, { mixingRunId: f.run.id, produced: "199.999", reason, shortfallReason: "spill" }, actor))
      .rejects.toThrow("200 kg is already packed. Batch produced can't be less than that.");
    await editBatchProducedCore(tx, { mixingRunId: f.run.id, produced: "200", reason, shortfallReason: "spill" }, actor);
  }));

  it("works only on a completed batch, for its operator or a manager", () => fixture(async (tx, f) => {
    const stranger = { id: "someone-else", name: "Other", permissions: ["operator.run.complete"] };
    await expect(editBatchProducedCore(tx, { mixingRunId: f.run.id, produced: "505", reason }, stranger)).rejects.toThrow("assigned to another operator");
    await tx.update(mixingRuns).set({ status: "in_progress" }).where(eq(mixingRuns.id, f.run.id));
    await expect(editBatchProducedCore(tx, { mixingRunId: f.run.id, produced: "505", reason }, { ...f.actor, name: "Packing actor" }))
      .rejects.toThrow("Batch produced can be changed here only after mixing is complete");
  }));

  it("lets a small packing through after a raise, at no chemical cost, and the batch cost still adds up", () => fixture(async (tx, f) => {
    const actor = { ...f.actor, name: "Packing actor" };
    const loose = (packs: number) => ({ ...f.input, requestId: randomUUID(), lines: [{ recipeId: f.formats[3].id, fullCartons: 0, partialPacks: 0, loosePacks: packs }] });
    // 200 kg packed takes 5000 × 200 / 500 = 2000.
    await record(tx, { ...f.input, requestId: randomUUID(), lines: [f.input.lines[0]] }, f.actor);
    await editBatchProducedCore(tx, { mixingRunId: f.run.id, produced: "600", reason }, actor);
    // 1 kg more: 5000 × 201 / 600 − 2000 is below 0, so it takes 0.
    await record(tx, loose(1), f.actor);
    // The rest of the batch takes what is left of the cost.
    await record(tx, loose(399), f.actor);
    const receipts = await tx.select().from(batchPackingReceipts).where(eq(batchPackingReceipts.mixingRunId, f.run.id));
    const costs = receipts.map((row) => (row.costAudit as { chemicalCost: string }).chemicalCost).sort((a, b) => Number(a) - Number(b));
    expect(costs).toEqual(["0.00", "2000.00", "3000.00"]);
  }));
});
