import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { packagingMaterials, products, recipes } from "@/db";
import { user } from "@/db/schemas/auth-schema";
import { entityRecipeRates } from "@/db/schemas/sales-erp-schema";
import { customers, distributorRateGroupMembers } from "@/db/schemas/sales-schema";
import type { Tx } from "@/lib/inventory/material-lots.server";
import type { EntityRecipeRateEntityType } from "@/lib/sales/entity-recipe-rate-config";
import {
  createRateGroupCore,
  deleteRateGroupCore,
  listRateGroupsCore,
  previewRateGroupCore,
  removeRateCore,
  saveRateCore,
  updateRateGroupCore,
} from "@/lib/sales/rate-groups.server";
import { buildConfiguredRecipePriceMap } from "@/server-functions/sales/invoice-posting-service";
import { withRollback } from "./with-rollback";

async function setup(tx: Tx) {
  const id = randomUUID();
  const [actor] = await tx.insert(user).values({ id, name: "Manager", email: `${id}@test.invalid` }).returning();
  const [product] = await tx.insert(products).values({ name: id }).returning();
  const [pack] = await tx.insert(packagingMaterials).values({ name: id }).returning();
  const format = {
    productId: product.id, batchSize: "500", batchUnit: "kg", containerType: "pack", containerPackagingId: pack.id, containersPerCarton: 10,
  };
  const [chips, nimko] = await tx.insert(recipes)
    .values([{ ...format, name: `${id} Chips` }, { ...format, name: `${id} Nimko` }]).returning();
  const [ali, bilal, khan, shop] = await tx.insert(customers).values([
    { name: "Ali", customerType: "distributor" },
    { name: "Bilal", customerType: "distributor" },
    { name: "Khan", customerType: "distributor" },
    { name: "Shop", customerType: "retailer" },
  ]).returning();

  const save = (entityId: string, recipeId: string, pricePerCarton: number, entityType: EntityRecipeRateEntityType = "distributor") =>
    saveRateCore(tx, { entityType, entityId, recipeId, pricePerCarton }, actor.id);
  const rates = async (entityId: string) =>
    Object.fromEntries(
      (await tx.select().from(entityRecipeRates).where(eq(entityRecipeRates.entityId, entityId)))
        .map((row) => [row.recipeId === chips.id ? "chips" : "nimko", row.pricePerCarton]),
    );
  const chipsAt = (price: string) => [{ recipeId: chips.id, pricePerCarton: price }];
  const nimkoAt = (price: string) => [{ recipeId: nimko.id, pricePerCarton: price }];
  const create = async (name: string, memberIds: string[], groupRates = chipsAt("4000")) =>
    createRateGroupCore(tx, {
      name, memberIds, rates: groupRates, changes: await previewRateGroupCore(tx, { addIds: memberIds, removeIds: [], rates: groupRates }),
    }, actor.id);
  const groupsOf = async (customerId: string) =>
    (await tx.select().from(distributorRateGroupMembers).where(eq(distributorRateGroupMembers.customerId, customerId)))
      .map((row) => row.groupId)
      .sort();

  await save(ali.id, chips.id, 4000);
  await save(khan.id, chips.id, 4100);
  await save(khan.id, nimko.id, 900);
  return { id, actor, chips, nimko, ali, bilal, khan, shop, save, rates, create, groupsOf, chipsAt, nimkoAt };
}

// A savepoint, so a database error does not end the test's own transaction.
const refused = (tx: Tx, run: (inner: Tx) => Promise<unknown>) => expect(tx.transaction(run)).rejects;

describe.skipIf(!process.env.TEST_DATABASE_URL)("distributor rate groups", () => {
  it("creates a group with typed prices and changes only those recipes for each member", () => withRollback(async (tx) => {
    const f = await setup(tx);
    expect(await previewRateGroupCore(tx, { addIds: [f.ali.id, f.bilal.id, f.khan.id], removeIds: [], rates: f.chipsAt("4000") })).toEqual([
      { customerId: f.bilal.id, customerName: "Bilal", recipeId: f.chips.id, recipeName: f.chips.name, from: null, to: "4000.00" },
      { customerId: f.khan.id, customerName: "Khan", recipeId: f.chips.id, recipeName: f.chips.name, from: "4100.00", to: "4000.00" },
    ]);
    const group = await f.create(f.id, [f.ali.id, f.bilal.id, f.khan.id]);
    for (const owner of [group.id, f.ali.id, f.bilal.id]) expect(await f.rates(owner)).toEqual({ chips: "4000.00" });
    // Khan's own Nimko price is not a group recipe, so it stays.
    expect(await f.rates(f.khan.id)).toEqual({ chips: "4000.00", nimko: "900.00" });
    expect((await listRateGroupsCore(tx)).find((row) => row.id === group.id)).toEqual({
      id: group.id, name: f.id, rateCount: 1,
      members: [{ id: f.ali.id, name: "Ali" }, { id: f.bilal.id, name: "Bilal" }, { id: f.khan.id, name: "Khan" }],
    });
  }));

  it("sets, changes and removes a rate for every member, and only for them", () => withRollback(async (tx) => {
    const f = await setup(tx);
    const group = await f.create(f.id, [f.ali.id, f.bilal.id]);
    await f.save(group.id, f.chips.id, 4200, "distributor_group");
    await f.save(group.id, f.nimko.id, 950.5, "distributor_group");
    for (const owner of [group.id, f.ali.id, f.bilal.id]) expect(await f.rates(owner)).toEqual({ chips: "4200.00", nimko: "950.50" });
    const [row] = await tx.select().from(entityRecipeRates)
      .where(and(eq(entityRecipeRates.entityId, group.id), eq(entityRecipeRates.recipeId, f.nimko.id)));
    await removeRateCore(tx, row.id);
    for (const owner of [group.id, f.ali.id, f.bilal.id]) expect(await f.rates(owner)).toEqual({ chips: "4200.00" });
    expect(await f.rates(f.khan.id)).toEqual({ chips: "4100.00", nimko: "900.00" });
  }));

  it("gives a member's new invoice the group rate", () => withRollback(async (tx) => {
    const f = await setup(tx);
    const group = await f.create(f.id, [f.ali.id, f.bilal.id]);
    await f.save(group.id, f.chips.id, 4200, "distributor_group");
    const prices = await buildConfiguredRecipePriceMap({ tx, customerType: "distributor", customerId: f.bilal.id });
    expect(prices.get(f.chips.id)).toBe(420); // 4200 for a carton of 10 packs
  }));

  it("changes nobody when a write fails", () => withRollback(async (tx) => {
    const f = await setup(tx);
    const group = await f.create(f.id, [f.ali.id, f.bilal.id]);
    // Too big for the price column.
    await refused(tx, (inner) => saveRateCore(inner, { entityType: "distributor_group", entityId: group.id, recipeId: f.chips.id, pricePerCarton: 1e11 }, null)).toThrow();
    for (const owner of [group.id, f.ali.id, f.bilal.id]) expect(await f.rates(owner)).toEqual({ chips: "4000.00" });
  }));

  it("joining takes the group's list; leaving and deleting keep prices", () => withRollback(async (tx) => {
    const f = await setup(tx);
    const group = await f.create(f.id, [f.ali.id, f.bilal.id]);
    const changes = await previewRateGroupCore(tx, { groupId: group.id, addIds: [f.khan.id], removeIds: [], rates: f.chipsAt("4000") });
    await updateRateGroupCore(tx, { id: group.id, name: `${f.id} new`, addIds: [f.khan.id], removeIds: [], rates: f.chipsAt("4000"), changes }, f.actor.id);
    expect(await f.rates(f.khan.id)).toEqual({ chips: "4000.00", nimko: "900.00" });
    expect(await f.groupsOf(f.khan.id)).toEqual([group.id]);

    await updateRateGroupCore(tx, { id: group.id, name: f.id, addIds: [], removeIds: [f.khan.id], rates: f.chipsAt("4000"), changes: [] }, f.actor.id);
    await f.save(group.id, f.chips.id, 4200, "distributor_group");
    expect(await f.rates(f.khan.id)).toEqual({ chips: "4000.00", nimko: "900.00" });
    await f.save(f.khan.id, f.chips.id, 4300);
    expect(await f.rates(f.khan.id)).toEqual({ chips: "4300.00", nimko: "900.00" });

    await deleteRateGroupCore(tx, group.id);
    expect(await f.rates(group.id)).toEqual({});
    expect(await f.rates(f.ali.id)).toEqual({ chips: "4200.00" });
    expect(await f.groupsOf(f.ali.id)).toEqual([]);
    await refused(tx, (inner) => deleteRateGroupCore(inner, group.id)).toThrow("Rate group not found.");
  }));

  it("keeps the price list of a group with no members", () => withRollback(async (tx) => {
    const f = await setup(tx);
    const group = await f.create(f.id, [f.ali.id]);
    await updateRateGroupCore(tx, { id: group.id, name: f.id, addIds: [], removeIds: [f.ali.id], rates: f.chipsAt("4000"), changes: [] }, f.actor.id);
    const changes = await previewRateGroupCore(tx, { groupId: group.id, addIds: [f.bilal.id], removeIds: [], rates: f.chipsAt("4000") });
    await updateRateGroupCore(tx, { id: group.id, name: f.id, addIds: [f.bilal.id], removeIds: [], rates: f.chipsAt("4000"), changes }, f.actor.id);
    expect(await f.rates(f.bilal.id)).toEqual({ chips: "4000.00" });
  }));

  it("refuses bad members, names and prices", () => withRollback(async (tx) => {
    const f = await setup(tx);
    const group = await f.create(f.id, [f.khan.id]);
    const make = (input: { name?: string; memberIds: string[]; rates?: { recipeId: string; pricePerCarton: string }[] }) =>
      refused(tx, (inner) => createRateGroupCore(inner, { name: randomUUID(), changes: [], rates: [], ...input }, null));
    await make({ name: "Second", memberIds: [f.ali.id, f.khan.id], rates: f.chipsAt("1") })
      .toThrow(`Khan can't be in both Second and ${f.id}: both price ${f.chips.name} (Rs 1.00 and Rs 4,000.00).`);
    await make({ memberIds: [f.ali.id, f.shop.id] }).toThrow("Only distributors can join a rate group.");
    await make({ memberIds: [f.ali.id], rates: [...f.chipsAt("1"), ...f.chipsAt("2")] }).toThrow("Each recipe can have only one group price.");
    await make({ name: f.id.toUpperCase(), memberIds: [f.ali.id] }).toThrow("A group with this name already exists.");
    expect(await f.groupsOf(f.ali.id)).toEqual([]);
    const other = await f.create(randomUUID(), [f.ali.id]);
    await refused(tx, (inner) => updateRateGroupCore(inner, { id: other.id, name: f.id, addIds: [], removeIds: [], rates: f.chipsAt("4000"), changes: [] }, null))
      .toThrow("A group with this name already exists.");
    expect(group.id).not.toBe(other.id);
  }));

  it("does not let a grouped distributor change a group recipe alone, but keeps their other prices their own", () => withRollback(async (tx) => {
    const f = await setup(tx);
    await f.create(f.id, [f.ali.id, f.bilal.id]);
    const message = `Ali's rate for this recipe is shared with the group ${f.id}. Change the group's rate instead.`;
    await refused(tx, () => f.save(f.ali.id, f.chips.id, 1)).toThrow(message);
    const [row] = await tx.select().from(entityRecipeRates).where(eq(entityRecipeRates.entityId, f.ali.id));
    await refused(tx, (inner) => removeRateCore(inner, row.id)).toThrow(message);
    await f.save(f.ali.id, f.nimko.id, 800);
    expect(await f.rates(f.ali.id)).toEqual({ chips: "4000.00", nimko: "800.00" });
    expect(await f.rates(f.bilal.id)).toEqual({ chips: "4000.00" });
    const [own] = await tx.select().from(entityRecipeRates).where(and(eq(entityRecipeRates.entityId, f.ali.id), eq(entityRecipeRates.recipeId, f.nimko.id)));
    await removeRateCore(tx, own.id);
    expect(await f.rates(f.ali.id)).toEqual({ chips: "4000.00" });
  }));

  it("edits the group's prices: changed and added recipes reach every member, a dropped one leaves current members", () => withRollback(async (tx) => {
    const f = await setup(tx);
    const group = await f.create(f.id, [f.ali.id, f.bilal.id]);
    await f.save(f.ali.id, f.nimko.id, 800);
    const rates = [{ recipeId: f.nimko.id, pricePerCarton: "950" }];
    const changes = await previewRateGroupCore(tx, { groupId: group.id, addIds: [f.khan.id], removeIds: [], rates });
    expect(changes.map((c) => [c.customerName, c.recipeId === f.chips.id ? "chips" : "nimko", c.from, c.to])).toEqual([
      ["Ali", "chips", "4000.00", null], ["Ali", "nimko", "800.00", "950.00"],
      ["Bilal", "chips", "4000.00", null], ["Bilal", "nimko", null, "950.00"],
      ["Khan", "nimko", "900.00", "950.00"],
    ]);
    await updateRateGroupCore(tx, { id: group.id, name: f.id, addIds: [f.khan.id], removeIds: [], rates, changes }, f.actor.id);
    for (const owner of [group.id, f.ali.id, f.bilal.id]) expect(await f.rates(owner)).toEqual({ nimko: "950.00" });
    // Khan joined now: his own Chips price was never a group price, so it stays.
    expect(await f.rates(f.khan.id)).toEqual({ chips: "4100.00", nimko: "950.00" });
  }));

  it("refuses a save when prices changed after the preview", () => withRollback(async (tx) => {
    const f = await setup(tx);
    const group = await f.create(f.id, [f.ali.id]);
    const changes = await previewRateGroupCore(tx, { groupId: group.id, addIds: [f.khan.id], removeIds: [], rates: f.chipsAt("4000") });
    const join = (inner: Tx) => updateRateGroupCore(inner, { id: group.id, name: f.id, addIds: [f.khan.id], removeIds: [], rates: f.chipsAt("4000"), changes }, null);
    const stale = "Prices changed since you checked. Look at the list again.";
    await f.save(f.khan.id, f.chips.id, 4150);
    await refused(tx, join).toThrow(stale);
    expect(await f.rates(f.khan.id)).toEqual({ chips: "4150.00", nimko: "900.00" });
  }));

  it("takes a customer out when they stop being a distributor", () => withRollback(async (tx) => {
    const f = await setup(tx);
    const group = await f.create(f.id, [f.ali.id, f.bilal.id]);
    // What changing the customer type does: they leave every group.
    await tx.update(customers).set({ customerType: "retailer" }).where(eq(customers.id, f.bilal.id));
    await tx.delete(distributorRateGroupMembers).where(eq(distributorRateGroupMembers.customerId, f.bilal.id));
    await f.save(group.id, f.chips.id, 4200, "distributor_group");
    expect(await f.rates(f.bilal.id)).toEqual({ chips: "4000.00" });
  }));

  it("leaves order booker and general rates as they were", () => withRollback(async (tx) => {
    const f = await setup(tx);
    const bookerId = randomUUID();
    await f.save(bookerId, f.chips.id, 3900, "order_booker");
    await f.save(bookerId, f.chips.id, 3950, "order_booker");
    expect(await f.rates(bookerId)).toEqual({ chips: "3950.00" });
    const [row] = await tx.select().from(entityRecipeRates).where(eq(entityRecipeRates.entityId, bookerId));
    await removeRateCore(tx, row.id);
    expect(await f.rates(bookerId)).toEqual({});
    await f.save("general", f.chips.id, 3800, "general");
    const prices = await buildConfiguredRecipePriceMap({ tx, customerType: "retailer", customerId: f.shop.id });
    expect(prices.get(f.chips.id)).toBe(380);
  }));

  it("puts a distributor in two groups that price different recipes", () => withRollback(async (tx) => {
    const f = await setup(tx);
    const chipsGroup = await f.create(f.id, [f.ali.id]);
    const nimkoGroup = await f.create(`${f.id} nimko`, [f.ali.id], f.nimkoAt("950"));
    expect(await f.groupsOf(f.ali.id)).toEqual([chipsGroup.id, nimkoGroup.id].sort());
    expect(await f.rates(f.ali.id)).toEqual({ chips: "4000.00", nimko: "950.00" });
    const listed = await listRateGroupsCore(tx);
    for (const group of [chipsGroup, nimkoGroup]) {
      expect(listed.find((row) => row.id === group.id)?.members).toEqual([{ id: f.ali.id, name: "Ali" }]);
    }
    // Leaving one group keeps the other group's prices and their own.
    await updateRateGroupCore(tx, { id: nimkoGroup.id, name: `${f.id} nimko`, addIds: [], removeIds: [f.ali.id], rates: f.nimkoAt("950"), changes: [] }, f.actor.id);
    expect(await f.groupsOf(f.ali.id)).toEqual([chipsGroup.id]);
    await f.save(chipsGroup.id, f.chips.id, 4100, "distributor_group");
    expect(await f.rates(f.ali.id)).toEqual({ chips: "4100.00", nimko: "950.00" });
  }));

  it("refuses any save that would let two of a distributor's groups price one recipe", () => withRollback(async (tx) => {
    const f = await setup(tx);
    const chipsGroup = await f.create(f.id, [f.ali.id]);
    const nimkoGroup = await f.create(`${f.id} nimko`, [f.ali.id, f.bilal.id], f.nimkoAt("950"));
    const clash = (group: string, other: string, price: string) =>
      `Ali can't be in both ${group} and ${other}: both price ${f.chips.name} (Rs ${price} and Rs 4,000.00).`;

    // A new group pricing Chips can't take Ali.
    await refused(tx, (inner) => previewRateGroupCore(inner, { name: "Third", addIds: [f.ali.id], removeIds: [], rates: f.chipsAt("3900") }))
      .toThrow(clash("Third", f.id, "3,900.00"));
    // The Nimko group can't add a Chips price, from the dialog or one price at a time.
    const withChips = [...f.nimkoAt("950"), ...f.chipsAt("3900")];
    await refused(tx, (inner) => updateRateGroupCore(inner, { id: nimkoGroup.id, name: `${f.id} nimko`, addIds: [], removeIds: [], rates: withChips, changes: [] }, null))
      .toThrow(clash(`${f.id} nimko`, f.id, "3,900.00"));
    await refused(tx, (inner) => saveRateCore(inner, { entityType: "distributor_group", entityId: nimkoGroup.id, recipeId: f.chips.id, pricePerCarton: 3900 }, null))
      .toThrow(clash(`${f.id} nimko`, f.id, "3,900.00"));
    expect(await f.rates(nimkoGroup.id)).toEqual({ nimko: "950.00" });
    expect(await f.rates(f.bilal.id)).toEqual({ nimko: "950.00" });

    // Ali's own Nimko price belongs to the Nimko group now.
    await refused(tx, () => f.save(f.ali.id, f.nimko.id, 1))
      .toThrow(`Ali's rate for this recipe is shared with the group ${f.id} nimko. Change the group's rate instead.`);
    expect(chipsGroup.id).not.toBe(nimkoGroup.id);
  }));
});
