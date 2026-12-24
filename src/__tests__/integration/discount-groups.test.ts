import { randomUUID } from "node:crypto";
import { and, asc, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { packagingMaterials, products, recipes } from "@/db";
import { user } from "@/db/schemas/auth-schema";
import { discountRules } from "@/db/schemas/sales-erp-schema";
import { customers } from "@/db/schemas/sales-schema";
import type { Tx } from "@/lib/inventory/material-lots.server";
import {
  assertOwnDiscountRule,
  createDiscountGroupCore,
  deleteDiscountGroupCore,
  listDiscountGroupsCore,
  previewDiscountGroupCore,
  updateDiscountGroupCore,
} from "@/lib/sales/discount-groups.server";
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
  const [ali, khan, shop] = await tx.insert(customers).values([
    { name: "Ali", customerType: "distributor" },
    { name: "Khan", customerType: "distributor" },
    { name: "Shop", customerType: "retailer" },
  ]).returning();
  await tx.insert(discountRules).values([
    { customerId: khan.id, recipeId: chips.id, quantityThreshold: 20, freeUnits: 1 },
    { customerId: khan.id, recipeId: nimko.id, quantityThreshold: 5, freeUnits: 1 },
  ]);
  const line = (recipeId: string, quantityThreshold: number, freeUnits: number) => ({ recipeId, quantityThreshold, freeUnits });
  const active = async (customerId: string) =>
    (await tx.select().from(discountRules)
      .where(and(eq(discountRules.customerId, customerId), eq(discountRules.isActive, true)))
      .orderBy(asc(discountRules.quantityThreshold)))
      .map((row) => `${row.recipeId === chips.id ? "chips" : "nimko"} ${row.quantityThreshold}+${row.freeUnits}`);
  const create = async (name: string, memberIds: string[], rules: ReturnType<typeof line>[]) =>
    createDiscountGroupCore(tx, {
      name, memberIds, rules, changes: await previewDiscountGroupCore(tx, { addIds: memberIds, removeIds: [], rules }),
    }, actor.id);
  const update = async (group: string, input: { name: string; addIds?: string[]; removeIds?: string[]; rules: ReturnType<typeof line>[] }) => {
    const full = { addIds: [], removeIds: [], ...input };
    const changes = await previewDiscountGroupCore(tx, { groupId: group, ...full });
    return updateDiscountGroupCore(tx, { id: group, ...full, changes }, actor.id);
  };
  return { id, actor, chips, nimko, ali, khan, shop, line, active, create, update };
}

// A savepoint, so a database error does not end the test's own transaction.
const refused = (tx: Tx, run: (inner: Tx) => Promise<unknown>) => expect(tx.transaction(run)).rejects;

describe.skipIf(!process.env.TEST_DATABASE_URL)("distributor discount groups", () => {
  it("gives every member the group's rules, archives the ones replaced and leaves other recipes", () => withRollback(async (tx) => {
    const f = await setup(tx);
    const rules = [f.line(f.chips.id, 10, 1), f.line(f.chips.id, 50, 7)];
    const group = await f.create(f.id, [f.ali.id, f.khan.id], rules);
    expect(await f.active(f.ali.id)).toEqual(["chips 10+1", "chips 50+7"]);
    expect(await f.active(f.khan.id)).toEqual(["nimko 5+1", "chips 10+1", "chips 50+7"]);
    const [old] = await tx.select().from(discountRules).where(and(eq(discountRules.customerId, f.khan.id), eq(discountRules.quantityThreshold, 20)));
    expect(old.isActive).toBe(false);
    expect(old.effectiveTo).not.toBeNull();
    expect((await listDiscountGroupsCore(tx)).find((row) => row.id === group.id)).toEqual({
      id: group.id, name: f.id, members: [{ id: f.ali.id, name: "Ali" }, { id: f.khan.id, name: "Khan" }], rules,
    });
  }));

  it("changes the group for all members, and leaving or deleting keeps their rules", () => withRollback(async (tx) => {
    const f = await setup(tx);
    const group = await f.create(f.id, [f.ali.id, f.khan.id], [f.line(f.chips.id, 10, 1)]);
    await f.update(group.id, { name: f.id, removeIds: [f.khan.id], rules: [f.line(f.chips.id, 12, 1)] });
    expect(await f.active(f.ali.id)).toEqual(["chips 12+1"]);
    expect(await f.active(f.khan.id)).toEqual(["nimko 5+1", "chips 10+1"]);
    await f.update(group.id, { name: f.id, rules: [f.line(f.nimko.id, 6, 1)] });
    expect(await f.active(f.ali.id)).toEqual(["nimko 6+1"]);
    await deleteDiscountGroupCore(tx, group.id);
    expect(await f.active(f.ali.id)).toEqual(["nimko 6+1"]);
    await assertOwnDiscountRule(tx, f.ali.id, f.nimko.id);
  }));

  it("refuses a member's own rule for a group recipe only", () => withRollback(async (tx) => {
    const f = await setup(tx);
    await f.create(f.id, [f.khan.id], [f.line(f.chips.id, 10, 1)]);
    await refused(tx, (inner) => assertOwnDiscountRule(inner, f.khan.id, f.chips.id))
      .toThrow(`Khan's discount for this recipe is shared with the group ${f.id}. Change the group's rule instead.`);
    await assertOwnDiscountRule(tx, f.khan.id, f.nimko.id);
    await assertOwnDiscountRule(tx, f.ali.id, f.chips.id);
  }));

  it("refuses clashing groups, non-distributors, taken names and stale previews", () => withRollback(async (tx) => {
    const f = await setup(tx);
    await f.create(f.id, [f.ali.id], [f.line(f.chips.id, 10, 1)]);
    const second = await f.create(`${f.id} two`, [f.ali.id], [f.line(f.nimko.id, 6, 1)]);
    await refused(tx, (inner) => previewDiscountGroupCore(inner, {
      groupId: second.id, addIds: [], removeIds: [], rules: [f.line(f.nimko.id, 6, 1), f.line(f.chips.id, 20, 3)],
    })).toThrow(`Ali can't be in both ${f.id} two and ${f.id}: both have a discount for ${f.chips.name} (Buy 20 get 3 and Buy 10 get 1).`);
    await refused(tx, (inner) => previewDiscountGroupCore(inner, { addIds: [f.shop.id], removeIds: [], rules: [] })).toThrow("Only distributors");
    const input = { memberIds: [f.khan.id], rules: [], changes: [] };
    await refused(tx, (inner) => createDiscountGroupCore(inner, { ...input, name: f.id.toUpperCase() }, null)).toThrow("A group with this name already exists.");
    await refused(tx, (inner) => createDiscountGroupCore(inner, { ...input, name: "New", rules: [f.line(f.chips.id, 10, 1)] }, null))
      .toThrow("Discounts changed since you checked.");
  }));
});
