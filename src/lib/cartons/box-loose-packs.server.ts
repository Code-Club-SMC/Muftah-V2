import Big from "big.js";
import { and, asc, desc, eq, isNotNull, lt, sql } from "drizzle-orm";
import { z } from "zod";
import type { db } from "@/db";
import { adjustmentLog, cartons } from "@/db/schemas/manufacturing-schema";
import { finishedGoodsStock, inventoryAuditLog, packagingMaterials, recipes, warehouses } from "@/db/schemas/inventory-schema";
import { packagingAllocations } from "@/db/schemas/production-schema";
import { listLotBalances, lockMaterialStock, takeLotPicks } from "@/lib/inventory/material-lots.server";
import { packagingUnit } from "@/lib/inventory/material-units";
import { rollLotPicks } from "@/lib/production/film-roll-lot";
import { lockCartonStock } from "./stock-adjustment.server";
import { moveOutsidePacks } from "./outside-packs.server";
import { planBoxing } from "./box-loose-packs";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export const boxLoosePacksSchema = z.object({
  recipeId: z.string().min(1),
  warehouseId: z.string().min(1),
  packs: z.number().int().positive().max(1_000_000),
});

async function boxingSetup(tx: Tx, recipeId: string, warehouseId: string) {
  const [recipe] = await tx.select().from(recipes).where(eq(recipes.id, recipeId));
  if (!recipe) throw new Error("Product not found");
  const capacity = recipe.cartonPackagingId ? recipe.containersPerCarton ?? 0 : 0;
  if (!recipe.cartonPackagingId || capacity <= 0) throw new Error("This product is not packed in cartons.");
  // Only cartons linked to a packing count in stock checks, so only those are filled.
  const partial = await tx.select({ id: cartons.id, currentPacks: cartons.currentPacks, packagingAllocationId: cartons.packagingAllocationId, capacity: cartons.capacity })
    .from(cartons)
    .where(and(eq(cartons.recipeId, recipeId), eq(cartons.warehouseId, warehouseId), eq(cartons.status, "PARTIAL"), isNotNull(cartons.packagingAllocationId), eq(cartons.capacity, capacity), lt(cartons.currentPacks, capacity)))
    .orderBy(asc(cartons.createdAt), asc(cartons.id));
  return { recipe, capacity, partial };
}

// What the "Pack loose packs into cartons" sheet shows for each floor: loose packs, room in
// part-filled cartons, and empty cartons in stock.
export async function loosePacksOverview(tx: Tx, recipeId: string) {
  const [recipe] = await tx.select().from(recipes).where(eq(recipes.id, recipeId));
  const capacity = recipe?.cartonPackagingId ? recipe.containersPerCarton ?? 0 : 0;
  if (!recipe || capacity <= 0) return { capacity: 0, cartonName: null, floors: [] };
  const [carton] = await tx.select({ name: packagingMaterials.name }).from(packagingMaterials).where(eq(packagingMaterials.id, recipe.cartonPackagingId!));
  const stock = await tx.select({ warehouseId: finishedGoodsStock.warehouseId, floor: warehouses.name, loose: finishedGoodsStock.quantityOutsidePacks })
    .from(finishedGoodsStock).innerJoin(warehouses, eq(warehouses.id, finishedGoodsStock.warehouseId))
    .where(and(eq(finishedGoodsStock.recipeId, recipeId), sql`${finishedGoodsStock.quantityOutsidePacks} > 0`))
    .orderBy(asc(warehouses.name));
  const floors = [];
  for (const row of stock) {
    const { partial } = await boxingSetup(tx, recipeId, row.warehouseId);
    const lots = await listLotBalances(tx, row.warehouseId, { materialType: "packaging", materialId: recipe.cartonPackagingId! });
    const emptyCartons = lots.reduce((sum, lot) => sum.plus(lot.quantity), new Big(0)).round(0, Big.roundDown).toNumber();
    floors.push({ warehouseId: row.warehouseId, floor: row.floor, loose: row.loose ?? 0, partial: partial.map(({ id, currentPacks }) => ({ id, currentPacks })), emptyCartons });
  }
  return { capacity, cartonName: carton?.name ?? "Carton", floors };
}

// Puts loose packs from the floor into cartons. Total packs and their value stay the same; each new
// carton leaves carton stock (oldest stock first) and its cost is added to the product's stock value.
export async function boxLoosePacks(tx: Tx, input: z.infer<typeof boxLoosePacksSchema>, userId: string) {
  const data = boxLoosePacksSchema.parse(input);
  // Lock order as packing: material stock, then finished goods, then carton rows.
  const [product] = await tx.select({ cartonPackagingId: recipes.cartonPackagingId }).from(recipes).where(eq(recipes.id, data.recipeId));
  if (product?.cartonPackagingId) await lockMaterialStock(tx, [data.warehouseId], [{ materialType: "packaging", materialId: product.cartonPackagingId }]);
  await lockCartonStock(tx, [{ warehouseId: data.warehouseId, recipeId: data.recipeId }]);
  const { recipe, capacity, partial } = await boxingSetup(tx, data.recipeId, data.warehouseId);
  const [stock] = await tx.select().from(finishedGoodsStock).where(and(eq(finishedGoodsStock.warehouseId, data.warehouseId), eq(finishedGoodsStock.recipeId, data.recipeId))).for("update");
  if (!stock || (stock.quantityOutsidePacks ?? 0) < data.packs) throw new Error(`Only ${stock?.quantityOutsidePacks ?? 0} loose packs are on this floor.`);
  // Carton rows are locked after stock, as everywhere else.
  const locked = partial.length ? await tx.select({ id: cartons.id, currentPacks: cartons.currentPacks, status: cartons.status }).from(cartons)
    .where(and(eq(cartons.recipeId, data.recipeId), eq(cartons.warehouseId, data.warehouseId), eq(cartons.status, "PARTIAL"))).orderBy(asc(cartons.id)).for("update") : [];
  const current = partial.map((carton) => ({ ...carton, currentPacks: locked.find((row) => row.id === carton.id)?.currentPacks ?? carton.currentPacks })).filter((carton) => locked.some((row) => row.id === carton.id));
  const plan = planBoxing(data.packs, capacity, current);

  // New cartons join the latest packing of this product on this floor, where loose packs come from.
  let allocationId: string | null = null;
  if (plan.newCartons.length) {
    const [latest] = await tx.select({ id: packagingAllocations.id }).from(packagingAllocations)
      .where(and(eq(packagingAllocations.recipeId, data.recipeId), eq(packagingAllocations.warehouseId, data.warehouseId), eq(packagingAllocations.status, "completed")))
      .orderBy(desc(packagingAllocations.completedAt), desc(packagingAllocations.id)).limit(1);
    if (!latest) throw new Error("No packing of this product on this floor to link new cartons to.");
    allocationId = latest.id;
  }

  // Empty cartons out of stock, oldest stock first.
  let cartonCost = new Big(0);
  if (plan.newCartons.length) {
    const materialId = recipe.cartonPackagingId!;
    const [material] = await tx.select().from(packagingMaterials).where(eq(packagingMaterials.id, materialId));
    const ref = { materialType: "packaging" as const, materialId };
    const needed = String(plan.newCartons.length);
    const picks = rollLotPicks(await listLotBalances(tx, data.warehouseId, ref), needed);
    if (!picks) throw new Error(`Not enough empty cartons (${material?.name ?? "carton"}) on this floor: ${needed} needed.`);
    const taken = await takeLotPicks(tx, { warehouseId: data.warehouseId, ref, name: material?.name ?? "Carton", unit: packagingUnit(material), required: needed, picks: picks.map((pick) => ({ lotId: pick.lotId, quantity: pick.take })), sourceType: "carton_boxing", sourceId: data.recipeId, oldestFirst: true });
    cartonCost = taken.reduce((sum, lot) => sum.plus(lot.totalCost), new Big(0));
    for (const lot of taken) {
      await tx.insert(inventoryAuditLog).values({ warehouseId: data.warehouseId, materialType: "packaging", materialId, lotId: lot.lotId, type: "debit", amount: lot.quantity, reason: `Empty cartons used to box loose packs of ${recipe.name}`, performedById: userId, referenceId: data.recipeId });
    }
  }

  for (const fill of plan.fills) {
    const carton = current.find((row) => row.id === fill.id)!;
    const after = carton.currentPacks + fill.add;
    await tx.update(cartons).set({ currentPacks: after, status: after === capacity ? "COMPLETE" : "PARTIAL", updatedAt: new Date() }).where(eq(cartons.id, carton.id));
    await tx.insert(adjustmentLog).values({ cartonId: carton.id, packagingAllocationId: carton.packagingAllocationId, sku: recipe.name, type: "LOOSE_BOXED", packsBefore: carton.currentPacks, delta: fill.add, packsAfter: after, reason: "Loose packs put into this carton", performedBy: userId });
  }
  if (plan.newCartons.length) {
    const created = await tx.insert(cartons).values(plan.newCartons.map((packs) => ({ recipeId: recipe.id, packagingAllocationId: allocationId, warehouseId: data.warehouseId, sku: recipe.name, capacity, currentPacks: packs, status: packs === capacity ? "COMPLETE" : "PARTIAL" }))).returning();
    await tx.insert(adjustmentLog).values(created.map((carton) => ({ cartonId: carton.id, packagingAllocationId: allocationId, sku: recipe.name, type: "LOOSE_BOXED", packsBefore: 0, delta: carton.currentPacks, packsAfter: carton.currentPacks, reason: "New carton filled with loose packs", performedBy: userId })));
  }

  await moveOutsidePacks(tx, { warehouseId: data.warehouseId, recipeId: data.recipeId, delta: -data.packs, referenceId: data.recipeId, type: "BOXED_INTO_CARTON", userId });
  // Same packs, now in cartons: the count stays, the value takes the empty cartons' cost.
  if (cartonCost.gt(0)) {
    const units = stock.quantityCartons * capacity + stock.quantityContainers;
    const value = new Big(stock.totalInventoryValue ?? 0).plus(cartonCost);
    const wac = units > 0 ? value.div(units) : new Big(stock.weightedAverageCostPerPack ?? 0);
    await tx.update(finishedGoodsStock).set({ totalInventoryValue: value.toFixed(2), weightedAverageCostPerPack: wac.toFixed(4), weightedAverageCostPerCarton: wac.times(capacity).toFixed(4), updatedAt: new Date() }).where(eq(finishedGoodsStock.id, stock.id));
  }
  return { success: true as const, filled: plan.fills.length, newCartons: plan.newCartons.length, cartonCost: cartonCost.toFixed(2) };
}
