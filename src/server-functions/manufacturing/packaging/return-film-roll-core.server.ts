import Big from "big.js";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { filmRolls, mixingRuns } from "@/db/schemas/production-schema";
import { inventoryAuditLog, packagingMaterials, warehouses } from "@/db/schemas/inventory-schema";
import type { LogActivityParams } from "@/lib/activity-logger.server";
import { lotPrice } from "@/lib/inventory/material-lots";
import { findOrCreateLot, lockMaterialStock, moveLotStock, type Tx } from "@/lib/inventory/material-lots.server";
import { authorizePacking } from "./batch-packing-core.server";

// Returned from a batch's packing screen: whoever may record that batch's packing may return a roll on its floor.
export const returnFilmRollSchema = z.object({ rollId: z.string().min(1), mixingRunId: z.string().min(1) });

type Actor = { id: string; name: string; permissions: readonly string[] | Set<string> };

// Takes an unfinished roll off the machine and puts its kg left back in the floor's stock.
// They go back at the roll's cost not yet charged to any packing, so no cost is lost or charged twice.
// Packings that used the roll keep what they were charged.
export async function returnFilmRollCore(tx: Tx, input: z.infer<typeof returnFilmRollSchema>, actor: Actor) {
  const data = returnFilmRollSchema.parse(input);
  const [run] = await tx.select({ operatorId: mixingRuns.operatorId, warehouseId: mixingRuns.warehouseId, status: mixingRuns.status }).from(mixingRuns).where(eq(mixingRuns.id, data.mixingRunId));
  if (!run) throw new Error("Mixing batch not found");
  authorizePacking(actor, run.operatorId);
  if (run.status !== "completed") throw new Error("Rolls can be returned only from a batch that is ready to pack.");
  const [found] = await tx.select({ warehouseId: filmRolls.warehouseId, materialId: filmRolls.materialId }).from(filmRolls).where(eq(filmRolls.id, data.rollId));
  if (!found) throw new Error("Film roll not found.");
  if (found.warehouseId !== run.warehouseId) throw new Error("This roll is on another factory floor.");
  const ref = { materialType: "packaging" as const, materialId: found.materialId };
  // Stock first, then the roll: the same lock order as packing.
  await lockMaterialStock(tx, [found.warehouseId], [ref]);
  const [roll] = await tx.select().from(filmRolls).where(eq(filmRolls.id, data.rollId)).for("update");
  if (roll.status !== "open") throw new Error("This roll is no longer on the machine. Reload the page.");
  const kg = new Big(roll.remainingKg);
  if (kg.lte(0)) throw new Error("This roll has no film left to return.");
  const costLeft = new Big(roll.totalCost).minus(roll.costCharged);
  const price = lotPrice(costLeft.div(kg));
  const lot = await findOrCreateLot(tx, ref, price);
  await moveLotStock(tx, { ref, lotId: lot.id, warehouseId: roll.warehouseId, delta: kg.toFixed(3), sourceType: "film_roll_return", sourceId: roll.id });
  const value = kg.times(price).round(2, Big.roundHalfUp);
  await tx.update(filmRolls).set({ status: "returned", remainingKg: "0", returnedKg: kg.toFixed(3), returnedById: actor.id, returnedAt: new Date() }).where(eq(filmRolls.id, roll.id));
  const [film] = await tx.select({ name: packagingMaterials.name }).from(packagingMaterials).where(eq(packagingMaterials.id, roll.materialId));
  const [floor] = await tx.select({ name: warehouses.name }).from(warehouses).where(eq(warehouses.id, roll.warehouseId));
  const description = `${actor.name} returned ${kg.toString()} kg of ${film?.name ?? "film"} from the machine to stock on ${floor?.name ?? "the floor"}, worth Rs ${value.toFixed(2)}`;
  await tx.insert(inventoryAuditLog).values({ warehouseId: roll.warehouseId, materialType: "packaging", materialId: roll.materialId, type: "credit", amount: kg.toFixed(3), reason: `Film roll ${roll.id} returned from the machine`, performedById: actor.id, referenceId: roll.id, lotId: lot.id });
  const activity: LogActivityParams = { module: "manufacturing", action: "film_roll_returned", entityType: "film_roll", entityId: roll.id, entityLabel: film?.name, actorId: actor.id, actorName: actor.name, description, metadata: { kg: kg.toFixed(3), unitPrice: price, value: value.toFixed(2) } };
  return { success: true as const, returnedKg: kg.toFixed(3), value: value.toFixed(2), activity };
}
