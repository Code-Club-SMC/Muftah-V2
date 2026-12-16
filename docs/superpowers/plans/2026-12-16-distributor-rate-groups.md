# Distributor Rate Groups Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Per the user's standing preference, do **not** run a review or browser walkthrough after each task. Do one review and one browser walkthrough after all tasks are done.

**Goal:** Let a manager put several distributors in a rate group, so one recipe rate change reaches all of them.

**Architecture:** A group's price list is stored in `entity_recipe_rates` under the new entity type `distributor_group`. Every member also keeps ordinary `distributor` rows, and the server writes the group's row and all members' rows in one transaction. Invoice posting, the invoice form and the offline snapshot keep reading `distributor` rows and are not changed. `customers.rate_group_id` holds membership.

**Tech Stack:** TanStack Start server functions, Drizzle ORM + PostgreSQL, React + shadcn/ui, TanStack Query, big.js, zod, Vitest (+ Testing Library).

**Spec:** `docs/superpowers/specs/2026-12-16-distributor-rate-groups-design.md`

**How far this code is checked:** it was written and run in a throwaway copy of commit `a36385b`. Typecheck, the new unit and screen tests, and the new database tests (on a temporary Postgres 18) passed there. The browser walkthrough has not been done.

## Global Constraints

- Never hand-edit files under `src/db/migrations/`. Change the schema, then run `bun run db:generate`.
- Production has real data. The schema change is additive only: one table, one nullable column, two indexes.
- Use Podman, never Docker.
- Do not touch the order booker self-service routes.
- Money is 2 decimals, handled with big.js, never JS floats.
- Lock order is always the group row, then customer rows by id.
- Error texts are copied exactly from the spec.
- The working tree has unrelated uncommitted lab report work. Stage only the files each task names. Never use `git add -A` or `git add .`.
- Do not commit on `main`. Task 1 creates the branch `feat/distributor-rate-groups`.
- End every commit message with the line `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## One refinement of the spec

Editing a group sends who **joins** (`addIds`) and who **leaves** (`removeIds`), not the full member list. If two managers edit the same group at once, neither silently undoes the other's change.

## File Structure

| File | Change | Responsibility |
|---|---|---|
| `src/db/schemas/sales-schema.ts` | Modify | `distributorRateGroups` table, `customers.rateGroupId` |
| `src/db/schemas/sales-erp-schema.ts` | Modify | Comments: the new entity type |
| `src/db/index.ts` | Modify | Export the table |
| `src/lib/sales/rate-groups.ts` | Create | Shared types, `compareRates`, `sameChanges`, `customerTypeUpdate` |
| `src/lib/sales/rate-groups.server.ts` | Create | All rules, locks and writes |
| `src/lib/sales/entity-recipe-rate-config.ts` | Modify | New entity type |
| `src/server-functions/sales/rate-groups-fn.ts` | Create | List, preview, create, update, delete |
| `src/server-functions/sales/entity-recipe-rates-fn.ts` | Modify | Save and remove go through the core |
| `src/server-functions/sales/customers-fn.ts` | Modify | Leaving a group when the type changes |
| `src/server-functions/sales/invoice-posting-service.ts` | Modify | Export the price lookup for the test |
| `src/hooks/sales/use-rate-groups.ts` | Create | Queries and mutations |
| `src/components/sales/recipe-rates/recipe-rates-tab.tsx` | Create | The tab, moved out of the 1,741-line page, then extended |
| `src/components/sales/recipe-rates/rate-group-dialog.tsx` | Create | Create and edit form with the price changes |
| `src/components/sales/recipe-rates/rate-group-panel.tsx` | Create | Group name, member note, edit and delete |
| `src/routes/_protected/sales/configurations/index.tsx` | Modify | Import the moved tab |
| `src/__tests__/rate-groups.test.ts` | Create | Pure function tests |
| `src/__tests__/integration/rate-groups.test.ts` | Create | Database tests |
| `src/__tests__/recipe-rates-tab.behavior.test.tsx` | Create | Screen tests |
| `src/__tests__/return-reasons-settings.behavior.test.tsx` | Modify | Mock the new hook, because it imports the page |

## Test database

Task 2 needs a database whose name ends in `_test`. Start a temporary one, and stop it after Task 5:

```bash
podman run -d --rm --name titan-rate-groups-pg -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=titan_test -p 127.0.0.1:5499:5432 docker.io/library/postgres:18.0-alpine3.22
export TEST_URL=postgres://postgres:postgres@127.0.0.1:5499/titan_test
```

---

### Task 1: Schema and the comparison

**Files:**
- Modify: `src/db/schemas/sales-schema.ts`, `src/db/schemas/sales-erp-schema.ts`, `src/db/index.ts`
- Create: `src/lib/sales/rate-groups.ts`
- Generated: the next `src/db/migrations/00NN_*.sql`, its snapshot, and the journal
- Test: `src/__tests__/rate-groups.test.ts`

**Interfaces:**
- Produces: table `distributorRateGroups` (`id, name, updatedById, createdAt, updatedAt`); column `customers.rateGroupId: string | null`
- Produces: types `RateLine`, `RateChange`, `NamedRateChange`, `RateGroup`, `CreateRateGroupInput`, `UpdateRateGroupInput`
- Produces: `ratePrice(value: string | number): string`, `compareRates(customerId: string, current: RateLine[], target: RateLine[]): RateChange[]`, `sameChanges(a: RateChange[], b: RateChange[]): boolean`, `customerTypeUpdate(customerType: string)`

- [ ] **Step 1: Create the branch**

```bash
git switch -c feat/distributor-rate-groups
```

- [ ] **Step 2: Write the failing test** in `src/__tests__/rate-groups.test.ts`

```ts
import { describe, expect, it } from "vitest";
import { compareRates, customerTypeUpdate, sameChanges } from "@/lib/sales/rate-groups";

const line = (recipeId: string, pricePerCarton: string) => ({ recipeId, pricePerCarton });

describe("rate group comparison", () => {
  it("finds changed, added and removed rates and leaves out equal ones", () => {
    const khan = [line("chips", "4100.00"), line("nimko", "900.00"), line("papad", "50")];
    const punjab = [line("chips", "4000.00"), line("papad", "50.00"), line("soda", "700.00")];
    expect(compareRates("khan", khan, punjab)).toEqual([
      { customerId: "khan", recipeId: "chips", from: "4100.00", to: "4000.00" },
      { customerId: "khan", recipeId: "nimko", from: "900.00", to: null },
      { customerId: "khan", recipeId: "soda", from: null, to: "700.00" },
    ]);
  });

  it("compares two change lists in any order, and notices a different price", () => {
    const a = { customerId: "khan", recipeId: "chips", from: "4100.00", to: "4000.00" };
    const b = { customerId: "khan", recipeId: "nimko", from: "900.00", to: null };
    expect(sameChanges([a, b], [b, a])).toBe(true);
    expect(sameChanges([a, b], [a])).toBe(false);
    expect(sameChanges([a], [{ ...a, to: "4200.00" }])).toBe(false);
  });

  it("takes a customer out of their group when they stop being a distributor", () => {
    expect(customerTypeUpdate("distributor")).toEqual({ customerType: "distributor" });
    expect(customerTypeUpdate("retailer")).toEqual({ customerType: "retailer", rateGroupId: null });
  });
});
```

- [ ] **Step 3: Run it and see it fail**

Run: `bun run test src/__tests__/rate-groups.test.ts`
Expected: FAIL, cannot resolve `@/lib/sales/rate-groups`.

- [ ] **Step 4: Create `src/lib/sales/rate-groups.ts`**

```ts
import Big from "big.js";

export type RateLine = { recipeId: string; pricePerCarton: string };

/** One price that changes when a distributor joins a group. `null` means "no rate". */
export type RateChange = {
  customerId: string;
  recipeId: string;
  from: string | null;
  to: string | null;
};

export type NamedRateChange = RateChange & { customerName: string; recipeName: string };

export type RateGroup = {
  id: string;
  name: string;
  members: { id: string; name: string }[];
  rateCount: number;
};

export type CreateRateGroupInput = {
  name: string;
  memberIds: string[];
  sourceCustomerId: string;
  /** The changes the user saw. Saving is refused if they no longer match. */
  changes: RateChange[];
};

export type UpdateRateGroupInput = {
  id: string;
  name: string;
  addIds: string[];
  removeIds: string[];
  changes: RateChange[];
};

export const ratePrice = (value: string | number) => new Big(value).toFixed(2);

/** What has to change for `current` to become exactly `target`. Unchanged rates are left out. */
export function compareRates(customerId: string, current: RateLine[], target: RateLine[]): RateChange[] {
  const before = new Map(current.map((line) => [line.recipeId, ratePrice(line.pricePerCarton)]));
  const after = new Map(target.map((line) => [line.recipeId, ratePrice(line.pricePerCarton)]));
  return [...new Set([...before.keys(), ...after.keys()])]
    .map((recipeId) => ({
      customerId,
      recipeId,
      from: before.get(recipeId) ?? null,
      to: after.get(recipeId) ?? null,
    }))
    .filter((change) => change.from !== change.to);
}

/** True when both lists hold the same changes, in any order. */
export function sameChanges(a: RateChange[], b: RateChange[]): boolean {
  const keys = (list: RateChange[]) =>
    list.map((c) => JSON.stringify([c.customerId, c.recipeId, c.from, c.to])).sort().join("\n");
  return keys(a) === keys(b);
}

/** Only distributors can be in a rate group, so any other type also leaves the group. */
export const customerTypeUpdate = (customerType: string) =>
  customerType === "distributor" ? { customerType } : { customerType, rateGroupId: null };
```

- [ ] **Step 5: Run the test again**

Run: `bun run test src/__tests__/rate-groups.test.ts`
Expected: PASS, 3 tests.

- [ ] **Step 6: Change the schema**

```diff
--- a/src/db/schemas/sales-schema.ts
+++ b/src/db/schemas/sales-schema.ts
@@ -49,6 +49,25 @@
   ],
 );
 
+// --- DISTRIBUTOR RATE GROUPS (members share one recipe price list) ---
+// The list itself is in entity_recipe_rates with entity_type "distributor_group".
+export const distributorRateGroups = pgTable(
+  "distributor_rate_groups",
+  {
+    id: text("id")
+      .primaryKey()
+      .$defaultFn(() => createId()),
+    name: text("name").notNull(),
+    updatedById: text("updated_by_id").references(() => user.id),
+    ...timestamps,
+  },
+  (table) => [
+    uniqueIndex("distributor_rate_groups_name_unique").on(
+      sql`lower(${table.name})`,
+    ),
+  ],
+);
+
 // --- CUSTOMERS ---
 export const customers = pgTable(
   "customers",
@@ -100,9 +119,14 @@
     defaultMargin: decimal("default_margin", { precision: 5, scale: 2 }).default("0"), // distributor default margin %
     creditLimit: decimal("credit_limit", { precision: 12, scale: 2 }).default("0"),
     creditHold: boolean("credit_hold").default(false),
+    rateGroupId: text("rate_group_id").references(
+      () => distributorRateGroups.id,
+      { onDelete: "set null" },
+    ),
     ...timestamps,
   },
   (table) => ({
+    rateGroupIdx: index("customers_rate_group_id_idx").on(table.rateGroupId),
     creditBalanceNonNegativeCheck: check(
       "customers_credit_balance_nonnegative_check",
       sql`${table.creditBalance} >= 0`,
```

```diff
--- a/src/db/schemas/sales-erp-schema.ts
+++ b/src/db/schemas/sales-erp-schema.ts
@@ -88,8 +88,8 @@
     id: text("id")
       .primaryKey()
       .$defaultFn(() => createId()),
-    entityType: text("entity_type").notNull(), // "distributor" | "order_booker" | "general"
-    entityId: text("entity_id").notNull(), // customers.id OR orderBookers.id OR "general"
+    entityType: text("entity_type").notNull(), // "distributor" | "distributor_group" | "order_booker" | "general"
+    entityId: text("entity_id").notNull(), // customers.id, distributorRateGroups.id, orderBookers.id OR "general"
     recipeId: text("recipe_id")
       .notNull()
       .references(() => recipes.id, { onDelete: "cascade" }),
```

```diff
--- a/src/db/index.ts
+++ b/src/db/index.ts
@@ -93,7 +93,13 @@
   returnLines,
   integrityAlerts,
 } = manufacturingSchema;
-export const { customers, invoices, invoiceItems, invoiceNumberCounters } = salesSchema;
+export const {
+  customers,
+  distributorRateGroups,
+  invoices,
+  invoiceItems,
+  invoiceNumberCounters,
+} = salesSchema;
 export const {
   salesmen,
   drivers,
```

- [ ] **Step 7: Generate the migration and read it, without editing it**

Run: `bun run db:generate`
Expected: one new SQL file with `CREATE TABLE "distributor_rate_groups"`, `ALTER TABLE "customers" ADD COLUMN "rate_group_id" text`, two foreign keys (`ON DELETE set null` on the customer one), a unique index on `lower("name")`, and `customers_rate_group_id_idx`. There must be no `DROP` and no change to another table. If there is one, stop and report it.

- [ ] **Step 8: Apply it to the test database**

Run: `DATABASE_URL=$TEST_URL bunx drizzle-kit migrate --config=drizzle.config.ts`
Expected: `migrations applied successfully!`

- [ ] **Step 9: Commit**

```bash
git add src/db/schemas/sales-schema.ts src/db/schemas/sales-erp-schema.ts src/db/index.ts src/db/migrations src/lib/sales/rate-groups.ts src/__tests__/rate-groups.test.ts
git commit -m "feat(sales): add distributor rate groups table and rate comparison"
```

---

### Task 2: Group rules and shared rate writes

**Files:**
- Create: `src/lib/sales/rate-groups.server.ts`
- Modify: `src/lib/sales/entity-recipe-rate-config.ts`, `src/server-functions/sales/invoice-posting-service.ts`
- Test: `src/__tests__/integration/rate-groups.test.ts`

**Interfaces:**
- Consumes: everything Task 1 produces; `Tx` from `@/lib/inventory/material-lots.server`
- Produces: `saveRateCore(tx, { entityType, entityId, recipeId, pricePerCarton: number }, updatedById)`, `removeRateCore(tx, rateId)`
- Produces: `listRateGroupsCore(tx): Promise<RateGroup[]>`, `previewRateGroupCore(tx, { groupId?, sourceCustomerId?, addIds }): Promise<NamedRateChange[]>`
- Produces: `createRateGroupCore(tx, CreateRateGroupInput, updatedById): Promise<{ id }>`, `updateRateGroupCore(tx, UpdateRateGroupInput, updatedById): Promise<{ id }>`, `deleteRateGroupCore(tx, id)`

- [ ] **Step 1: Write the failing database tests** in `src/__tests__/integration/rate-groups.test.ts`

```ts
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { packagingMaterials, products, recipes } from "@/db";
import { user } from "@/db/schemas/auth-schema";
import { entityRecipeRates } from "@/db/schemas/sales-erp-schema";
import { customers } from "@/db/schemas/sales-schema";
import type { Tx } from "@/lib/inventory/material-lots.server";
import type { EntityRecipeRateEntityType } from "@/lib/sales/entity-recipe-rate-config";
import { customerTypeUpdate } from "@/lib/sales/rate-groups";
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
  const create = async (name: string, memberIds: string[], sourceCustomerId: string) =>
    createRateGroupCore(tx, {
      name, memberIds, sourceCustomerId, changes: await previewRateGroupCore(tx, { sourceCustomerId, addIds: memberIds }),
    }, actor.id);
  const groupOf = async (customerId: string) =>
    (await tx.select().from(customers).where(eq(customers.id, customerId)))[0].rateGroupId;

  await save(ali.id, chips.id, 4000);
  await save(khan.id, chips.id, 4100);
  await save(khan.id, nimko.id, 900);
  return { id, actor, chips, nimko, ali, bilal, khan, shop, save, rates, create, groupOf };
}

// A savepoint, so a database error does not end the test's own transaction.
const refused = (tx: Tx, run: (inner: Tx) => Promise<unknown>) => expect(tx.transaction(run)).rejects;

describe.skipIf(!process.env.TEST_DATABASE_URL)("distributor rate groups", () => {
  it("creates a group and copies the chosen distributor's list to every member", () => withRollback(async (tx) => {
    const f = await setup(tx);
    expect(await previewRateGroupCore(tx, { sourceCustomerId: f.ali.id, addIds: [f.ali.id, f.bilal.id, f.khan.id] })).toEqual([
      { customerId: f.bilal.id, customerName: "Bilal", recipeId: f.chips.id, recipeName: f.chips.name, from: null, to: "4000.00" },
      { customerId: f.khan.id, customerName: "Khan", recipeId: f.chips.id, recipeName: f.chips.name, from: "4100.00", to: "4000.00" },
      { customerId: f.khan.id, customerName: "Khan", recipeId: f.nimko.id, recipeName: f.nimko.name, from: "900.00", to: null },
    ]);
    const group = await f.create(f.id, [f.ali.id, f.bilal.id, f.khan.id], f.ali.id);
    for (const owner of [group.id, f.ali.id, f.bilal.id, f.khan.id]) expect(await f.rates(owner)).toEqual({ chips: "4000.00" });
    expect((await listRateGroupsCore(tx)).find((row) => row.id === group.id)).toEqual({
      id: group.id, name: f.id, rateCount: 1,
      members: [{ id: f.ali.id, name: "Ali" }, { id: f.bilal.id, name: "Bilal" }, { id: f.khan.id, name: "Khan" }],
    });
  }));

  it("sets, changes and removes a rate for every member, and only for them", () => withRollback(async (tx) => {
    const f = await setup(tx);
    const group = await f.create(f.id, [f.ali.id, f.bilal.id], f.ali.id);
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
    const group = await f.create(f.id, [f.ali.id, f.bilal.id], f.ali.id);
    await f.save(group.id, f.chips.id, 4200, "distributor_group");
    const prices = await buildConfiguredRecipePriceMap({ tx, customerType: "distributor", customerId: f.bilal.id });
    expect(prices.get(f.chips.id)).toBe(420); // 4200 for a carton of 10 packs
  }));

  it("changes nobody when a write fails", () => withRollback(async (tx) => {
    const f = await setup(tx);
    const group = await f.create(f.id, [f.ali.id, f.bilal.id], f.ali.id);
    // Too big for the price column.
    await refused(tx, (inner) => saveRateCore(inner, { entityType: "distributor_group", entityId: group.id, recipeId: f.chips.id, pricePerCarton: 1e11 }, null)).toThrow();
    for (const owner of [group.id, f.ali.id, f.bilal.id]) expect(await f.rates(owner)).toEqual({ chips: "4000.00" });
  }));

  it("joining takes the group's list; leaving and deleting keep prices", () => withRollback(async (tx) => {
    const f = await setup(tx);
    const group = await f.create(f.id, [f.ali.id, f.bilal.id], f.ali.id);
    const changes = await previewRateGroupCore(tx, { groupId: group.id, addIds: [f.khan.id] });
    await updateRateGroupCore(tx, { id: group.id, name: `${f.id} new`, addIds: [f.khan.id], removeIds: [], changes }, f.actor.id);
    expect(await f.rates(f.khan.id)).toEqual({ chips: "4000.00" });
    expect(await f.groupOf(f.khan.id)).toBe(group.id);

    await updateRateGroupCore(tx, { id: group.id, name: f.id, addIds: [], removeIds: [f.khan.id], changes: [] }, f.actor.id);
    await f.save(group.id, f.chips.id, 4200, "distributor_group");
    expect(await f.rates(f.khan.id)).toEqual({ chips: "4000.00" });
    await f.save(f.khan.id, f.chips.id, 4300);
    expect(await f.rates(f.khan.id)).toEqual({ chips: "4300.00" });

    await deleteRateGroupCore(tx, group.id);
    expect(await f.rates(group.id)).toEqual({});
    expect(await f.rates(f.ali.id)).toEqual({ chips: "4200.00" });
    expect(await f.groupOf(f.ali.id)).toBeNull();
    await refused(tx, (inner) => deleteRateGroupCore(inner, group.id)).toThrow("Rate group not found.");
  }));

  it("keeps the price list of a group with no members", () => withRollback(async (tx) => {
    const f = await setup(tx);
    const group = await f.create(f.id, [f.ali.id], f.ali.id);
    await updateRateGroupCore(tx, { id: group.id, name: f.id, addIds: [], removeIds: [f.ali.id], changes: [] }, f.actor.id);
    const changes = await previewRateGroupCore(tx, { groupId: group.id, addIds: [f.bilal.id] });
    await updateRateGroupCore(tx, { id: group.id, name: f.id, addIds: [f.bilal.id], removeIds: [], changes }, f.actor.id);
    expect(await f.rates(f.bilal.id)).toEqual({ chips: "4000.00" });
  }));

  it("refuses bad members, names and starting distributors", () => withRollback(async (tx) => {
    const f = await setup(tx);
    const group = await f.create(f.id, [f.khan.id], f.khan.id);
    const make = (input: { name?: string; memberIds: string[]; sourceCustomerId: string }) =>
      refused(tx, (inner) => createRateGroupCore(inner, { name: randomUUID(), changes: [], ...input }, null));
    await make({ memberIds: [f.ali.id, f.khan.id], sourceCustomerId: f.ali.id }).toThrow(`Khan is already in the group ${f.id}.`);
    await make({ memberIds: [f.ali.id, f.shop.id], sourceCustomerId: f.ali.id }).toThrow("Only distributors can join a rate group.");
    await make({ memberIds: [f.ali.id], sourceCustomerId: f.bilal.id }).toThrow("Pick which distributor's prices to start with.");
    await make({ name: f.id.toUpperCase(), memberIds: [f.ali.id], sourceCustomerId: f.ali.id }).toThrow("A group with this name already exists.");
    expect(await f.groupOf(f.ali.id)).toBeNull();
    const other = await f.create(randomUUID(), [f.ali.id], f.ali.id);
    await refused(tx, (inner) => updateRateGroupCore(inner, { id: other.id, name: f.id, addIds: [], removeIds: [], changes: [] }, null))
      .toThrow("A group with this name already exists.");
    expect(group.id).not.toBe(other.id);
  }));

  it("does not let a grouped distributor's rate change or go alone", () => withRollback(async (tx) => {
    const f = await setup(tx);
    await f.create(f.id, [f.ali.id, f.bilal.id], f.ali.id);
    const message = `Ali's rates are shared with the group ${f.id}. Change the group's rate instead.`;
    await refused(tx, () => f.save(f.ali.id, f.chips.id, 1)).toThrow(message);
    const [row] = await tx.select().from(entityRecipeRates).where(eq(entityRecipeRates.entityId, f.ali.id));
    await refused(tx, (inner) => removeRateCore(inner, row.id)).toThrow(message);
    expect(await f.rates(f.ali.id)).toEqual({ chips: "4000.00" });
  }));

  it("refuses a save when prices changed after the preview", () => withRollback(async (tx) => {
    const f = await setup(tx);
    const group = await f.create(f.id, [f.ali.id], f.ali.id);
    const changes = await previewRateGroupCore(tx, { groupId: group.id, addIds: [f.khan.id] });
    const join = (inner: Tx) => updateRateGroupCore(inner, { id: group.id, name: f.id, addIds: [f.khan.id], removeIds: [], changes }, null);
    const stale = "Prices changed since you checked. Look at the list again.";
    await f.save(f.khan.id, f.chips.id, 4150);
    await refused(tx, join).toThrow(stale);
    await f.save(f.khan.id, f.chips.id, 4100);
    await f.save(group.id, f.chips.id, 4200, "distributor_group");
    await refused(tx, join).toThrow(stale);
    expect(await f.rates(f.khan.id)).toEqual({ chips: "4100.00", nimko: "900.00" });
  }));

  it("takes a customer out when they stop being a distributor", () => withRollback(async (tx) => {
    const f = await setup(tx);
    const group = await f.create(f.id, [f.ali.id, f.bilal.id], f.ali.id);
    await tx.update(customers).set(customerTypeUpdate("retailer")).where(eq(customers.id, f.bilal.id));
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
});
```

- [ ] **Step 2: Run them and see them fail**

Run: `TEST_DATABASE_URL=$TEST_URL bunx vitest run --config vitest.integration.config.ts src/__tests__/integration/rate-groups.test.ts`
Expected: FAIL, cannot resolve `@/lib/sales/rate-groups.server`.

- [ ] **Step 3: Add the entity type and export the price lookup**

```diff
--- a/src/lib/sales/entity-recipe-rate-config.ts
+++ b/src/lib/sales/entity-recipe-rate-config.ts
@@ -2,5 +2,6 @@
 
 export type EntityRecipeRateEntityType =
   | "distributor"
+  | "distributor_group"
   | "order_booker"
   | "general";
```

```diff
--- a/src/server-functions/sales/invoice-posting-service.ts
+++ b/src/server-functions/sales/invoice-posting-service.ts
@@ -344,7 +344,7 @@
   stagedItemId: string | null;
 };
 
-const buildConfiguredRecipePriceMap = async ({
+export const buildConfiguredRecipePriceMap = async ({
   tx,
   customerType,
   customerId,
```

- [ ] **Step 4: Create `src/lib/sales/rate-groups.server.ts`**

```ts
import { and, asc, count, eq, inArray, isNotNull, or, sql } from "drizzle-orm";
import { recipes } from "@/db/schemas/inventory-schema";
import { entityRecipeRates } from "@/db/schemas/sales-erp-schema";
import { customers, distributorRateGroups } from "@/db/schemas/sales-schema";
import type { Tx } from "@/lib/inventory/material-lots.server";
import type { EntityRecipeRateEntityType } from "@/lib/sales/entity-recipe-rate-config";
import {
  compareRates,
  type CreateRateGroupInput,
  type NamedRateChange,
  type RateChange,
  type RateGroup,
  ratePrice,
  sameChanges,
  type UpdateRateGroupInput,
} from "@/lib/sales/rate-groups";

type RateOwner = { entityType: EntityRecipeRateEntityType; entityId: string };

// Lock order everywhere: the group first, then customers by id.

async function lockGroup(tx: Tx, id: string) {
  const [group] = await tx
    .select({ id: distributorRateGroups.id, name: distributorRateGroups.name })
    .from(distributorRateGroups)
    .where(eq(distributorRateGroups.id, id))
    .for("update");
  if (!group) throw new Error("Rate group not found.");
  return group;
}

const lockMembers = (tx: Tx, groupId: string) =>
  tx
    .select({ id: customers.id })
    .from(customers)
    .where(eq(customers.rateGroupId, groupId))
    .orderBy(asc(customers.id))
    .for("update");

const lockCustomers = (tx: Tx, ids: string[]) =>
  tx
    .select({
      id: customers.id,
      name: customers.name,
      customerType: customers.customerType,
      rateGroupId: customers.rateGroupId,
    })
    .from(customers)
    .where(inArray(customers.id, ids))
    .orderBy(asc(customers.id))
    .for("update");

async function groupName(tx: Tx, id: string) {
  const [group] = await tx
    .select({ name: distributorRateGroups.name })
    .from(distributorRateGroups)
    .where(eq(distributorRateGroups.id, id));
  return group?.name ?? "";
}

/** Everyone whose rows must change together with this owner's, locked. */
async function lockRateOwners(tx: Tx, owner: RateOwner): Promise<RateOwner[]> {
  if (owner.entityType === "distributor_group") {
    await lockGroup(tx, owner.entityId);
    const members = await lockMembers(tx, owner.entityId);
    return [owner, ...members.map((m) => ({ entityType: "distributor" as const, entityId: m.id }))];
  }
  if (owner.entityType === "distributor") {
    const [customer] = await lockCustomers(tx, [owner.entityId]);
    if (customer?.rateGroupId) {
      throw new Error(
        `${customer.name}'s rates are shared with the group ${await groupName(tx, customer.rateGroupId)}. Change the group's rate instead.`,
      );
    }
  }
  return [owner];
}

async function upsertRates(
  tx: Tx,
  rows: (RateOwner & { recipeId: string; pricePerCarton: string })[],
  updatedById: string | null,
) {
  if (!rows.length) return;
  await tx
    .insert(entityRecipeRates)
    .values(rows.map((row) => ({ ...row, updatedById })))
    .onConflictDoUpdate({
      target: [entityRecipeRates.entityType, entityRecipeRates.entityId, entityRecipeRates.recipeId],
      set: { pricePerCarton: sql`excluded.price_per_carton`, updatedById, updatedAt: new Date() },
    });
}

export async function saveRateCore(
  tx: Tx,
  input: RateOwner & { recipeId: string; pricePerCarton: number },
  updatedById: string | null,
) {
  const { entityType, entityId, recipeId } = input;
  const owners = await lockRateOwners(tx, { entityType, entityId });
  const pricePerCarton = ratePrice(input.pricePerCarton);
  await upsertRates(tx, owners.map((owner) => ({ ...owner, recipeId, pricePerCarton })), updatedById);
  return { success: true };
}

export async function removeRateCore(tx: Tx, rateId: string) {
  const [rate] = await tx.select().from(entityRecipeRates).where(eq(entityRecipeRates.id, rateId));
  if (!rate) return;
  const owners = await lockRateOwners(tx, {
    entityType: rate.entityType as EntityRecipeRateEntityType,
    entityId: rate.entityId,
  });
  await tx.delete(entityRecipeRates).where(
    and(
      eq(entityRecipeRates.recipeId, rate.recipeId),
      or(
        ...owners.map((owner) =>
          and(eq(entityRecipeRates.entityType, owner.entityType), eq(entityRecipeRates.entityId, owner.entityId)),
        ),
      ),
    ),
  );
}

export async function listRateGroupsCore(tx: Tx): Promise<RateGroup[]> {
  const groups = await tx
    .select({ id: distributorRateGroups.id, name: distributorRateGroups.name })
    .from(distributorRateGroups)
    .orderBy(asc(distributorRateGroups.name));
  const members = await tx
    .select({ id: customers.id, name: customers.name, groupId: customers.rateGroupId })
    .from(customers)
    .where(isNotNull(customers.rateGroupId))
    .orderBy(asc(customers.name));
  const counts = await tx
    .select({ groupId: entityRecipeRates.entityId, value: count() })
    .from(entityRecipeRates)
    .where(eq(entityRecipeRates.entityType, "distributor_group"))
    .groupBy(entityRecipeRates.entityId);
  return groups.map((group) => ({
    ...group,
    members: members.filter((m) => m.groupId === group.id).map(({ id, name }) => ({ id, name })),
    rateCount: counts.find((c) => c.groupId === group.id)?.value ?? 0,
  }));
}

const ratesOf = (tx: Tx, entityType: EntityRecipeRateEntityType, entityIds: string[]) =>
  tx
    .select({
      entityId: entityRecipeRates.entityId,
      recipeId: entityRecipeRates.recipeId,
      pricePerCarton: entityRecipeRates.pricePerCarton,
    })
    .from(entityRecipeRates)
    .where(and(eq(entityRecipeRates.entityType, entityType), inArray(entityRecipeRates.entityId, entityIds)));

/** Refuses anyone who can't join. `groupId` is the group being joined, or null for a new one. */
async function assertCanJoin(
  tx: Tx,
  found: Awaited<ReturnType<typeof lockCustomers>>,
  ids: string[],
  groupId: string | null,
) {
  const joiners = found.filter((customer) => ids.includes(customer.id));
  if (joiners.length !== new Set(ids).size || joiners.some((c) => c.customerType !== "distributor")) {
    throw new Error("Only distributors can join a rate group.");
  }
  for (const customer of joiners) {
    if (customer.rateGroupId && customer.rateGroupId !== groupId) {
      throw new Error(`${customer.name} is already in the group ${await groupName(tx, customer.rateGroupId)}.`);
    }
  }
}

async function joinChanges(tx: Tx, target: Awaited<ReturnType<typeof ratesOf>>, customerIds: string[]) {
  const current = await ratesOf(tx, "distributor", customerIds);
  return [...new Set(customerIds)].flatMap((id) =>
    compareRates(id, current.filter((line) => line.entityId === id), target),
  );
}

function assertSeen(actual: RateChange[], seen: RateChange[]) {
  if (!sameChanges(actual, seen)) {
    throw new Error("Prices changed since you checked. Look at the list again.");
  }
}

async function applyChanges(tx: Tx, changes: RateChange[], updatedById: string | null) {
  await upsertRates(
    tx,
    changes.flatMap((change) =>
      change.to === null
        ? []
        : [{ entityType: "distributor" as const, entityId: change.customerId, recipeId: change.recipeId, pricePerCarton: change.to }],
    ),
    updatedById,
  );
  const removed = changes.filter((change) => change.to === null);
  if (removed.length) {
    await tx.delete(entityRecipeRates).where(
      and(
        eq(entityRecipeRates.entityType, "distributor"),
        or(
          ...removed.map((change) =>
            and(eq(entityRecipeRates.entityId, change.customerId), eq(entityRecipeRates.recipeId, change.recipeId)),
          ),
        ),
      ),
    );
  }
}

async function refuseTakenName<T>(write: Promise<T>): Promise<T> {
  try {
    return await write;
  } catch (error) {
    const constraint = (error as { cause?: { constraint?: string } }).cause?.constraint;
    if (constraint === "distributor_rate_groups_name_unique") {
      throw new Error("A group with this name already exists.");
    }
    throw error;
  }
}

/** Prices that would change: for a new group (`sourceCustomerId`) or an existing one (`groupId`). */
export async function previewRateGroupCore(
  tx: Tx,
  input: { groupId?: string; sourceCustomerId?: string; addIds: string[] },
): Promise<NamedRateChange[]> {
  if (input.groupId) await lockGroup(tx, input.groupId);
  const found = await lockCustomers(tx, input.addIds);
  await assertCanJoin(tx, found, input.addIds, input.groupId ?? null);
  if (!input.groupId && !(input.sourceCustomerId && input.addIds.includes(input.sourceCustomerId))) {
    throw new Error("Pick which distributor's prices to start with.");
  }
  const target = input.groupId
    ? await ratesOf(tx, "distributor_group", [input.groupId])
    : await ratesOf(tx, "distributor", [input.sourceCustomerId as string]);
  const changes = await joinChanges(tx, target, input.addIds);
  if (!changes.length) return [];
  const names = await tx
    .select({ id: recipes.id, name: recipes.name })
    .from(recipes)
    .where(inArray(recipes.id, changes.map((change) => change.recipeId)));
  return changes
    .map((change) => ({
      ...change,
      customerName: found.find((c) => c.id === change.customerId)?.name ?? "",
      recipeName: names.find((r) => r.id === change.recipeId)?.name ?? "",
    }))
    .sort((a, b) => a.customerName.localeCompare(b.customerName) || a.recipeName.localeCompare(b.recipeName));
}

export async function createRateGroupCore(
  tx: Tx,
  input: CreateRateGroupInput,
  updatedById: string | null,
) {
  const found = await lockCustomers(tx, input.memberIds);
  await assertCanJoin(tx, found, input.memberIds, null);
  if (!input.memberIds.includes(input.sourceCustomerId)) {
    throw new Error("Pick which distributor's prices to start with.");
  }
  const target = await ratesOf(tx, "distributor", [input.sourceCustomerId]);
  const changes = await joinChanges(tx, target, input.memberIds);
  assertSeen(changes, input.changes);

  const [group] = await refuseTakenName(
    tx
      .insert(distributorRateGroups)
      .values({ name: input.name, updatedById })
      .returning({ id: distributorRateGroups.id }),
  );
  await upsertRates(
    tx,
    target.map(({ recipeId, pricePerCarton }) => ({
      entityType: "distributor_group" as const, entityId: group.id, recipeId, pricePerCarton,
    })),
    updatedById,
  );
  await applyChanges(tx, changes, updatedById);
  await tx.update(customers).set({ rateGroupId: group.id }).where(inArray(customers.id, input.memberIds));
  return group;
}

export async function updateRateGroupCore(
  tx: Tx,
  input: UpdateRateGroupInput,
  updatedById: string | null,
) {
  await lockGroup(tx, input.id);
  const found = await lockCustomers(tx, [...input.addIds, ...input.removeIds]);
  await assertCanJoin(tx, found, input.addIds, input.id);
  const target = await ratesOf(tx, "distributor_group", [input.id]);
  const changes = await joinChanges(tx, target, input.addIds);
  assertSeen(changes, input.changes);

  await refuseTakenName(
    tx
      .update(distributorRateGroups)
      .set({ name: input.name, updatedById, updatedAt: new Date() })
      .where(eq(distributorRateGroups.id, input.id)),
  );
  await applyChanges(tx, changes, updatedById);
  await tx.update(customers).set({ rateGroupId: input.id }).where(inArray(customers.id, input.addIds));
  // Leaving keeps the distributor's own rows, so their prices stay as they are.
  await tx
    .update(customers)
    .set({ rateGroupId: null })
    .where(and(inArray(customers.id, input.removeIds), eq(customers.rateGroupId, input.id)));
  return { id: input.id };
}

export async function deleteRateGroupCore(tx: Tx, id: string) {
  await lockGroup(tx, id);
  await lockMembers(tx, id);
  await tx
    .delete(entityRecipeRates)
    .where(and(eq(entityRecipeRates.entityType, "distributor_group"), eq(entityRecipeRates.entityId, id)));
  // The foreign key clears the members' rate_group_id. Their own rate rows stay.
  await tx.delete(distributorRateGroups).where(eq(distributorRateGroups.id, id));
  return { success: true };
}
```

- [ ] **Step 5: Run the database tests again**

Run: `TEST_DATABASE_URL=$TEST_URL bunx vitest run --config vitest.integration.config.ts src/__tests__/integration/rate-groups.test.ts`
Expected: PASS, 11 tests.

- [ ] **Step 6: Commit**

```bash
git add src/lib/sales/rate-groups.server.ts src/lib/sales/entity-recipe-rate-config.ts src/server-functions/sales/invoice-posting-service.ts src/__tests__/integration/rate-groups.test.ts
git commit -m "feat(sales): share recipe rates across a distributor group"
```

---

### Task 3: Server functions and hooks

**Files:**
- Create: `src/server-functions/sales/rate-groups-fn.ts`, `src/hooks/sales/use-rate-groups.ts`
- Modify: `src/server-functions/sales/entity-recipe-rates-fn.ts`, `src/server-functions/sales/customers-fn.ts`

**Interfaces:**
- Consumes: the cores from Task 2, `customerTypeUpdate` from Task 1
- Produces: `getRateGroupsFn`, `previewRateGroupFn`, `createRateGroupFn`, `updateRateGroupFn`, `deleteRateGroupFn`
- Produces: `useRateGroups(enabled?)`, `useRateGroupPreview({ groupId?, sourceCustomerId?, addIds }, enabled)`, `useCreateRateGroup()`, `useUpdateRateGroup()`, `useDeleteRateGroup()` (its `mutate` takes the group id)

These files only connect tested parts, so the checks here are the typecheck and the existing tests. Task 5 tests them through the screen.

- [ ] **Step 1: Create `src/server-functions/sales/rate-groups-fn.ts`**

`@/db` is imported inside the handlers, as in `return-reasons-fn.ts`.

```ts
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSalesConfigManageMiddleware, requireSalesConfigViewMiddleware } from "@/lib/middlewares";
import {
  createRateGroupCore,
  deleteRateGroupCore,
  listRateGroupsCore,
  previewRateGroupCore,
  updateRateGroupCore,
} from "@/lib/sales/rate-groups.server";

const id = z.string().min(1);
const name = z.string().trim().min(1, "Enter a group name.").max(80);
const price = z.string().regex(/^\d+\.\d{2}$/).nullable();
const changes = z.array(z.object({ customerId: id, recipeId: id, from: price, to: price }));

export const getRateGroupsFn = createServerFn()
  .middleware([requireSalesConfigViewMiddleware])
  .handler(async () => {
    const { db } = await import("@/db");
    return db.transaction((tx) => listRateGroupsCore(tx));
  });

export const previewRateGroupFn = createServerFn()
  .middleware([requireSalesConfigManageMiddleware])
  .inputValidator((input: any) =>
    z
      .object({
        groupId: id.optional(),
        sourceCustomerId: id.optional(),
        addIds: z.array(id).min(1, "Pick at least one distributor."),
      })
      .parse(input),
  )
  .handler(async ({ data }) => {
    const { db } = await import("@/db");
    return db.transaction((tx) => previewRateGroupCore(tx, data));
  });

export const createRateGroupFn = createServerFn({ method: "POST" })
  .middleware([requireSalesConfigManageMiddleware])
  .inputValidator((input: any) =>
    z
      .object({
        name,
        memberIds: z.array(id).min(1, "Pick at least one distributor."),
        sourceCustomerId: z.string().min(1, "Pick which distributor's prices to start with."),
        changes,
      })
      .parse(input),
  )
  .handler(async ({ data, context }) => {
    const { db } = await import("@/db");
    const userId = context.authContext?.session?.user?.id ?? null;
    return db.transaction((tx) => createRateGroupCore(tx, data, userId));
  });

export const updateRateGroupFn = createServerFn({ method: "POST" })
  .middleware([requireSalesConfigManageMiddleware])
  .inputValidator((input: any) =>
    z.object({ id, name, addIds: z.array(id), removeIds: z.array(id), changes }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const { db } = await import("@/db");
    const userId = context.authContext?.session?.user?.id ?? null;
    return db.transaction((tx) => updateRateGroupCore(tx, data, userId));
  });

export const deleteRateGroupFn = createServerFn({ method: "POST" })
  .middleware([requireSalesConfigManageMiddleware])
  .inputValidator((input: any) => z.object({ id }).parse(input))
  .handler(async ({ data }) => {
    const { db } = await import("@/db");
    return db.transaction((tx) => deleteRateGroupCore(tx, data.id));
  });
```

- [ ] **Step 2: Send single rate saves and removals through the core**

```diff
--- a/src/server-functions/sales/entity-recipe-rates-fn.ts
+++ b/src/server-functions/sales/entity-recipe-rates-fn.ts
@@ -4,8 +4,8 @@
 import { recipes } from "@/db/schemas/inventory-schema";
 import { eq, and, desc } from "drizzle-orm";
 import { z } from "zod";
-import { createId } from "@paralleldrive/cuid2";
 import { GENERAL_RECIPE_RATE_ENTITY_ID } from "@/lib/sales/entity-recipe-rate-config";
+import { removeRateCore, saveRateCore } from "@/lib/sales/rate-groups.server";
 import {
   requireSalesConfigViewMiddleware,
   requireSalesConfigManageMiddleware,
@@ -16,10 +16,12 @@
 // ENTITY RECIPE RATES
 // Polymorphic per-entity carton pricing for distributors, order bookers,
 // and general walk-in invoices.
-// entityType ∈ {'distributor', 'order_booker', 'general'}.
+// entityType ∈ {'distributor', 'distributor_group', 'order_booker', 'general'}.
+// A group's rates are copied to its members' 'distributor' rows, so price lookups
+// never need to know about groups.
 // ═══════════════════════════════════════════════════════════════════════════
 
-const entityTypeSchema = z.enum(["distributor", "order_booker", "general"]);
+const entityTypeSchema = z.enum(["distributor", "distributor_group", "order_booker", "general"]);
 
 export const getEntityRecipeRatesFn = createServerFn()
   .middleware([requireSalesConfigViewMiddleware])
@@ -147,40 +149,13 @@
     }
 
     const updatedById = context.authContext?.session?.user?.id ?? null;
-    const existing = await db.query.entityRecipeRates.findFirst({
-      where: and(
-        eq(entityRecipeRates.entityType, data.entityType),
-        eq(entityRecipeRates.entityId, data.entityId),
-        eq(entityRecipeRates.recipeId, data.recipeId),
-      ),
-    });
-    if (existing) {
-      await db
-        .update(entityRecipeRates)
-        .set({
-          pricePerCarton: data.pricePerCarton.toString(),
-          updatedById,
-          updatedAt: new Date(),
-        })
-        .where(eq(entityRecipeRates.id, existing.id));
-      return { id: existing.id, created: false };
-    }
-    const id = createId();
-    await db.insert(entityRecipeRates).values({
-      id,
-      entityType: data.entityType,
-      entityId: data.entityId,
-      recipeId: data.recipeId,
-      pricePerCarton: data.pricePerCarton.toString(),
-      updatedById,
-    });
-    return { id, created: true };
+    return await db.transaction((tx) => saveRateCore(tx, data, updatedById));
   });
 
 export const deleteEntityRecipeRateFn = createServerFn()
   .middleware([requireSalesConfigManageMiddleware])
   .inputValidator((input: any) => z.object({ id: z.string() }).parse(input))
   .handler(async ({ data }) => {
-    await db.delete(entityRecipeRates).where(eq(entityRecipeRates.id, data.id));
+    await db.transaction((tx) => removeRateCore(tx, data.id));
     return { success: true };
   });
```

- [ ] **Step 3: Take customers out of their group when the type changes**

```diff
--- a/src/server-functions/sales/customers-fn.ts
+++ b/src/server-functions/sales/customers-fn.ts
@@ -7,6 +7,7 @@
 import { parseISO, isValid } from "date-fns";
 import { createId } from "@paralleldrive/cuid2";
 import { logActivityQuiet } from "@/lib/activity-logger.server";
+import { customerTypeUpdate } from "@/lib/sales/rate-groups";
 
 // ── Shared sort config ─────────────────────────────────────────────────────
 const customerSortFields = {
@@ -390,7 +391,7 @@
       sanitizedUpdates.bankAccount = normalizeOptionalText(updates.bankAccount);
     }
     if (updates.customerType !== undefined) {
-      sanitizedUpdates.customerType = updates.customerType;
+      Object.assign(sanitizedUpdates, customerTypeUpdate(updates.customerType));
     }
     if (updates.defaultMargin !== undefined) {
       sanitizedUpdates.defaultMargin = normalizeDecimalString(updates.defaultMargin, "0");
```

- [ ] **Step 4: Create `src/hooks/sales/use-rate-groups.ts`**

```ts
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { entityRecipeRateKeys } from "@/hooks/sales/use-entity-recipe-rates";
import type { CreateRateGroupInput, UpdateRateGroupInput } from "@/lib/sales/rate-groups";
import {
  createRateGroupFn,
  deleteRateGroupFn,
  getRateGroupsFn,
  previewRateGroupFn,
  updateRateGroupFn,
} from "@/server-functions/sales/rate-groups-fn";

// Under the recipe rate keys, so any rate change also refreshes groups and previews.
const listKey = [...entityRecipeRateKeys.all, "groups"] as const;
const previewKey = [...entityRecipeRateKeys.all, "group-preview"] as const;

export function useRateGroups(enabled = true) {
  return useQuery({ queryKey: listKey, queryFn: () => getRateGroupsFn(), enabled, staleTime: 0 });
}

export function useRateGroupPreview(
  input: { groupId?: string; sourceCustomerId?: string; addIds: string[] },
  enabled: boolean,
) {
  return useQuery({
    queryKey: [...previewKey, input],
    queryFn: () => previewRateGroupFn({ data: input }),
    enabled,
    staleTime: 0,
    retry: false,
  });
}

function useRateGroupMutation<TInput, TResult>(mutationFn: (input: TInput) => Promise<TResult>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    // Also after a refusal: "prices changed" needs a fresh preview.
    onSettled: () => queryClient.invalidateQueries({ queryKey: entityRecipeRateKeys.all }),
  });
}

export const useCreateRateGroup = () =>
  useRateGroupMutation((data: CreateRateGroupInput) => createRateGroupFn({ data }));

export const useUpdateRateGroup = () =>
  useRateGroupMutation((data: UpdateRateGroupInput) => updateRateGroupFn({ data }));

export const useDeleteRateGroup = () =>
  useRateGroupMutation((id: string) => deleteRateGroupFn({ data: { id } }));
```

- [ ] **Step 5: Check**

Run: `bun run typecheck && bun run test src/lib/sales-workflows.test.ts src/__tests__/rate-groups.test.ts`
Expected: no type errors, all tests pass.

- [ ] **Step 6: Commit**

```bash
git add src/server-functions/sales/rate-groups-fn.ts src/server-functions/sales/entity-recipe-rates-fn.ts src/server-functions/sales/customers-fn.ts src/hooks/sales/use-rate-groups.ts
git commit -m "feat(sales): add rate group server functions and hooks"
```

---

### Task 4: Move the Recipe Rates tab to its own file

A move only, with no change in behaviour, so Task 5's diff stays readable and the tab can be tested alone.

**Files:**
- Create: `src/components/sales/recipe-rates/recipe-rates-tab.tsx`
- Modify: `src/routes/_protected/sales/configurations/index.tsx`

**Interfaces:**
- Produces: `export function RecipeRatesTab()`

- [ ] **Step 1: Create the new file.** Start it with this header:

```tsx
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, ChevronDown, Package, Pencil, Plus, Search, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  useDeleteEntityRecipeRate,
  useGetEntityRecipeRatesForEntity,
  useUpsertEntityRecipeRate,
} from "@/hooks/sales/use-entity-recipe-rates";
import {
  GENERAL_RECIPE_RATE_ENTITY_ID,
  type EntityRecipeRateEntityType,
} from "@/lib/sales/entity-recipe-rate-config";
import { getCustomersByTypeFn, getOrderBookersFn, getRecipesFn } from "@/server-functions/sales/sales-config-fn";

const PKR = (v: number) =>
  `PKR ${v.toLocaleString("en-PK", { minimumFractionDigits: 2 })}`;
```

Below it, paste everything in `src/routes/_protected/sales/configurations/index.tsx` from the line `// ── Recipe Rates Tab ───…` to the end of the file (`RecipeRatesTab`, `RecipeProductGroup`, `RecipeRateRow`). Change `function RecipeRatesTab()` to `export function RecipeRatesTab()`.

- [ ] **Step 2: Delete those same lines from the page, and change its imports**

```diff
--- a/src/routes/_protected/sales/configurations/index.tsx
+++ b/src/routes/_protected/sales/configurations/index.tsx
@@ -48,12 +48,6 @@
 } from "@/hooks/sales/use-order-booker-commission";
 import { useGetOrderBookers } from "@/hooks/sales/use-sales-people";
 import {
-  useGetEntityRecipeRatesForEntity,
-  useUpsertEntityRecipeRate,
-  useDeleteEntityRecipeRate,
-} from "@/hooks/sales/use-entity-recipe-rates";
-import { getOrderBookersFn } from "@/server-functions/sales/sales-config-fn";
-import {
   getActiveTadaRateFn,
   listTadaRatesFn,
   listEmployeeTadaRatesFn,
@@ -64,18 +58,10 @@
 import { useGetDrivers } from "@/hooks/sales/use-driver-trips";
 import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
 import { format } from "date-fns";
-import { Trash2, Plus, Settings, Car, Pencil, Search, ChevronDown, Package, Check, Archive, History, Clock, RotateCcw } from "lucide-react";
+import { Trash2, Plus, Settings, Car, Pencil, Search, Archive, History, Clock, RotateCcw } from "lucide-react";
 import { toast } from "sonner";
 import { DatePicker } from "@/components/custom/date-picker";
-import {
-  Collapsible,
-  CollapsibleTrigger,
-  CollapsibleContent,
-} from "@/components/ui/collapsible";
-import {
-  GENERAL_RECIPE_RATE_ENTITY_ID,
-  type EntityRecipeRateEntityType,
-} from "@/lib/sales/entity-recipe-rate-config";
+import { RecipeRatesTab } from "@/components/sales/recipe-rates/recipe-rates-tab";
 import { ReturnReasonsSettings } from "@/components/sales/returns/return-reasons-settings";
 
 const PKR = (v: number) =>
```

- [ ] **Step 3: Check**

Run: `bun run typecheck && bun run test src/__tests__/return-reasons-settings.behavior.test.tsx`
Expected: no type errors, all tests pass.

- [ ] **Step 4: Commit**

```bash
git add src/components/sales/recipe-rates/recipe-rates-tab.tsx src/routes/_protected/sales/configurations/index.tsx
git commit -m "refactor(sales): move the recipe rates tab to its own file"
```

---

### Task 5: Groups on the Recipe Rates tab

**Files:**
- Create: `src/components/sales/recipe-rates/rate-group-dialog.tsx`, `src/components/sales/recipe-rates/rate-group-panel.tsx`
- Modify: `src/components/sales/recipe-rates/recipe-rates-tab.tsx`, `src/__tests__/return-reasons-settings.behavior.test.tsx`
- Test: `src/__tests__/recipe-rates-tab.behavior.test.tsx`

**Interfaces:**
- Consumes: the hooks from Task 3, `RateGroup` and `NamedRateChange` from Task 1, `RecipeRatesTab` from Task 4
- Produces: `RateGroupDialog({ group, groups, distributors, onClose, onSaved })`, `RateGroupPanel({ group, pickedCustomerId, groups, distributors, canManage, onDeleted })`

- [ ] **Step 1: Write the failing screen tests** in `src/__tests__/recipe-rates-tab.behavior.test.tsx`

```tsx
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RecipeRatesTab } from "@/components/sales/recipe-rates/recipe-rates-tab";

const mocks = vi.hoisted(() => ({
  permissions: ["*"] as string[],
  groups: vi.fn(),
  preview: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  rates: vi.fn(),
  saveRate: vi.fn(),
}));

vi.mock("@/hooks/use-viewer-access", () => ({
  useViewerAccess: () => ({ data: { permissions: mocks.permissions } }),
}));
vi.mock("@/server-functions/sales/rate-groups-fn", () => ({
  getRateGroupsFn: mocks.groups,
  previewRateGroupFn: mocks.preview,
  createRateGroupFn: mocks.create,
  updateRateGroupFn: mocks.update,
  deleteRateGroupFn: mocks.remove,
}));
vi.mock("@/server-functions/sales/entity-recipe-rates-fn", () => ({
  getEntityRecipeRatesFn: vi.fn(),
  getEntityRecipeRatesForEntityFn: mocks.rates,
  getRecipeRatesForEntityFn: vi.fn(),
  upsertEntityRecipeRateFn: mocks.saveRate,
  deleteEntityRecipeRateFn: vi.fn(),
}));
vi.mock("@/server-functions/sales/sales-config-fn", () => ({
  getCustomersByTypeFn: vi.fn().mockImplementation(async () => ({
    data: [{ id: "ali", name: "Ali" }, { id: "bilal", name: "Bilal" }, { id: "khan", name: "Khan" }, { id: "omar", name: "Omar" }],
  })),
  getOrderBookersFn: vi.fn().mockImplementation(async () => []),
  getRecipesFn: vi.fn().mockImplementation(async () => [
    { id: "chips", name: "Chips 50g", containersPerCarton: 10, product: { id: "p", name: "Chips" } },
  ]),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

let client: QueryClient;

beforeEach(() => {
  HTMLElement.prototype.scrollIntoView = vi.fn();
  HTMLElement.prototype.hasPointerCapture = vi.fn(() => false);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  mocks.permissions = ["*"];
  mocks.groups.mockReset().mockResolvedValue([
    { id: "g1", name: "Punjab", members: [{ id: "ali", name: "Ali" }, { id: "bilal", name: "Bilal" }], rateCount: 1 },
  ]);
  mocks.preview.mockReset().mockResolvedValue([
    { customerId: "khan", customerName: "Khan", recipeId: "chips", recipeName: "Chips 50g", from: "4100.00", to: "4000.00" },
    { customerId: "khan", customerName: "Khan", recipeId: "nimko", recipeName: "Nimko", from: "900.00", to: null },
  ]);
  mocks.create.mockReset().mockResolvedValue({ id: "g2" });
  mocks.update.mockReset().mockResolvedValue({ id: "g1" });
  mocks.remove.mockReset().mockResolvedValue({ success: true });
  mocks.rates.mockReset().mockResolvedValue([{ id: "r1", recipeId: "chips", pricePerCarton: "4000.00" }]);
  mocks.saveRate.mockReset().mockResolvedValue({ success: true });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><RecipeRatesTab /></QueryClientProvider>);
});

afterEach(() => {
  cleanup();
  client.clear();
});

async function choose(trigger: HTMLElement, option: string) {
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  fireEvent.keyDown(await screen.findByRole("option", { name: option }), { key: "Enter" });
}

async function pickDistributor(option: string) {
  await choose(screen.getAllByRole("combobox")[0], "Distributor");
  const picker = await screen.findByRole("combobox", { name: "Distributor or group" });
  await waitFor(() => expect((picker as HTMLButtonElement).disabled).toBe(false));
  await choose(picker, option);
}

const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;

it("opens the shared list for a grouped distributor and saves the rate on the group", async () => {
  await pickDistributor("Ali · Punjab");
  await screen.findByText("Ali shares these rates with Bilal. A change here applies to all of them.");
  await waitFor(() => expect(mocks.rates).toHaveBeenCalledWith({ data: { entityType: "distributor_group", entityId: "g1" } }));

  fireEvent.click(await screen.findByRole("button", { name: /^Chips/ }));
  const row = (await screen.findByText("Chips 50g")).closest("div.flex") as HTMLElement;
  fireEvent.click(within(row).getByRole("button"));
  const price = screen.getByLabelText("Price per carton");
  fireEvent.change(price, { target: { value: "4200" } });
  fireEvent.keyDown(price, { key: "Enter" });
  await waitFor(() => expect(mocks.saveRate.mock.calls[0]?.[0]).toEqual({
    data: { entityType: "distributor_group", entityId: "g1", recipeId: "chips", pricePerCarton: 4200 },
  }));
});

it("opens an ungrouped distributor's own list", async () => {
  await pickDistributor("Khan");
  await waitFor(() => expect(mocks.rates).toHaveBeenCalledWith({ data: { entityType: "distributor", entityId: "khan" } }));
  expect(screen.queryByRole("button", { name: "Edit group" })).toBeNull();
});

it("shows price changes before creating, and blocks members of other groups", async () => {
  await choose(screen.getAllByRole("combobox")[0], "Distributor");
  const open = await screen.findByRole("button", { name: "New group" });
  await waitFor(() => expect((open as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(open);

  expect((screen.getByRole("checkbox", { name: "Ali" }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getAllByText("In Punjab")).toHaveLength(2);
  expect(button("Create group").disabled).toBe(true);

  fireEvent.change(screen.getByLabelText("Group name"), { target: { value: " Sindh " } });
  fireEvent.click(screen.getByRole("checkbox", { name: "Omar" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Khan" }));
  screen.getByText("Pick which distributor's prices to start with.");
  fireEvent.change(screen.getByLabelText("Start with prices from"), { target: { value: "omar" } });

  await screen.findByText("PKR 4,100 to PKR 4,000");
  screen.getByText("PKR 900 removed");
  expect(mocks.preview).toHaveBeenCalledWith({ data: { sourceCustomerId: "omar", addIds: ["khan", "omar"] } });

  fireEvent.click(button("Create group"));
  await waitFor(() => expect(mocks.create).toHaveBeenCalledWith({
    data: {
      name: "Sindh", memberIds: ["khan", "omar"], sourceCustomerId: "omar",
      changes: [
        { customerId: "khan", recipeId: "chips", from: "4100.00", to: "4000.00" },
        { customerId: "khan", recipeId: "nimko", from: "900.00", to: null },
      ],
    },
  }));
});

it("edits members, and shows a fresh preview when prices changed", async () => {
  await pickDistributor("Punjab (2)");
  fireEvent.click(await screen.findByRole("button", { name: "Edit group" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Bilal" }));
  screen.getByText("Bilal will leave the group and keep their current prices.");
  fireEvent.click(screen.getByRole("checkbox", { name: "Khan" }));
  await screen.findByText("PKR 4,100 to PKR 4,000");

  mocks.update.mockRejectedValueOnce(new Error("Prices changed since you checked. Look at the list again."));
  mocks.preview.mockResolvedValue([]);
  fireEvent.click(button("Save group"));
  await screen.findByText("Prices changed since you checked. Look at the list again.");
  await screen.findByText("No prices will change.");

  fireEvent.click(button("Save group"));
  await waitFor(() => expect(mocks.update).toHaveBeenLastCalledWith({
    data: { id: "g1", name: "Punjab", addIds: ["khan"], removeIds: ["bilal"], changes: [] },
  }));
});

it("asks before deleting a group", async () => {
  await pickDistributor("Punjab (2)");
  fireEvent.click(await screen.findByRole("button", { name: "Delete group" }));
  screen.getByText("Members keep their current prices but will no longer change together.");
  expect(mocks.remove).not.toHaveBeenCalled();
  fireEvent.click(button("Delete"));
  await waitFor(() => expect(mocks.remove).toHaveBeenCalledWith({ data: { id: "g1" } }));
});

it("hides the group buttons from a view-only user", async () => {
  mocks.permissions = ["sales.config.view", "sales.view"];
  await pickDistributor("Punjab (2)");
  await screen.findByText("Members: Ali and Bilal. A change here applies to all of them.");
  for (const name of ["New group", "Edit group", "Delete group"]) {
    expect(screen.queryByRole("button", { name })).toBeNull();
  }
});
```

- [ ] **Step 2: Run them and see them fail**

Run: `bun run test src/__tests__/recipe-rates-tab.behavior.test.tsx`
Expected: FAIL, no "Distributor or group" picker and no "New group" button.

- [ ] **Step 3: Create `src/components/sales/recipe-rates/rate-group-dialog.tsx`**

```tsx
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { useCreateRateGroup, useRateGroupPreview, useUpdateRateGroup } from "@/hooks/sales/use-rate-groups";
import type { NamedRateChange, RateGroup } from "@/lib/sales/rate-groups";

const rupees = (value: string) =>
  `PKR ${Number(value).toLocaleString("en-PK", { maximumFractionDigits: 2 })}`;

function changeText({ from, to }: NamedRateChange) {
  if (from === null) return `${rupees(to as string)} added`;
  if (to === null) return `${rupees(from)} removed`;
  return `${rupees(from)} to ${rupees(to)}`;
}

/** Create a group, or edit `group`. Mount it only while open, so every opening starts fresh. */
export function RateGroupDialog({
  group,
  groups,
  distributors,
  onClose,
  onSaved,
}: {
  group: RateGroup | null;
  groups: RateGroup[];
  distributors: { id: string; name: string }[];
  onClose: () => void;
  onSaved: (groupId: string) => void;
}) {
  const memberIds = group?.members.map((member) => member.id) ?? [];
  const [name, setName] = useState(group?.name ?? "");
  const [search, setSearch] = useState("");
  const [ticked, setTicked] = useState<string[]>(memberIds);
  const [sourceId, setSourceId] = useState("");
  const create = useCreateRateGroup();
  const update = useUpdateRateGroup();

  const addIds = ticked.filter((id) => !memberIds.includes(id)).sort();
  const leaving = group?.members.filter((member) => !ticked.includes(member.id)) ?? [];
  const needsPreview = addIds.length > 0 && (group !== null || sourceId !== "");
  const preview = useRateGroupPreview(
    group ? { groupId: group.id, addIds } : { sourceCustomerId: sourceId, addIds },
    needsPreview,
  );
  const previewReady = preview.isSuccess && !preview.isFetching;
  const changes = needsPreview ? (preview.data ?? []) : [];

  const problem = !name.trim()
    ? "Enter a group name."
    : !group && !ticked.length
      ? "Pick at least one distributor."
      : !group && !sourceId
        ? "Pick which distributor's prices to start with."
        : null;
  const saving = create.isPending || update.isPending;
  const error = create.error ?? update.error ?? preview.error;

  const otherGroupOf = (id: string) =>
    groups.find((other) => other.id !== group?.id && other.members.some((member) => member.id === id));
  const shown = distributors.filter((d) => d.name.toLowerCase().includes(search.trim().toLowerCase()));

  const toggle = (id: string, on: boolean) => {
    setTicked((ids) => (on ? [...ids, id] : ids.filter((other) => other !== id)));
    if (!on && id === sourceId) setSourceId("");
  };

  const save = () => {
    const seen = changes.map(({ customerId, recipeId, from, to }) => ({ customerId, recipeId, from, to }));
    const done = (saved: { id: string }) => {
      toast.success("Rate group saved");
      onSaved(saved.id);
    };
    if (group) {
      update.mutate(
        { id: group.id, name: name.trim(), addIds, removeIds: leaving.map((member) => member.id), changes: seen },
        { onSuccess: done },
      );
    } else {
      create.mutate(
        { name: name.trim(), memberIds: addIds, sourceCustomerId: sourceId, changes: seen },
        { onSuccess: done },
      );
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{group ? "Edit rate group" : "New rate group"}</DialogTitle>
          <DialogDescription>
            Distributors in a group share all recipe rates. Change a rate once and it changes for all of them.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="rate-group-name">Group name</Label>
            <Input id="rate-group-name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="rate-group-search">Distributors</Label>
            <Input
              id="rate-group-search"
              placeholder="Search distributors"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <div className="max-h-48 divide-y overflow-y-auto rounded-md border">
              {shown.map((distributor) => {
                const other = otherGroupOf(distributor.id);
                return (
                  <label key={distributor.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                    <Checkbox
                      aria-label={distributor.name}
                      checked={ticked.includes(distributor.id)}
                      disabled={!!other || saving}
                      onCheckedChange={(on) => toggle(distributor.id, on === true)}
                    />
                    <span className="flex-1 truncate">{distributor.name}</span>
                    {other && <span className="text-xs text-muted-foreground">In {other.name}</span>}
                  </label>
                );
              })}
              {!shown.length && (
                <p className="px-3 py-4 text-center text-sm text-muted-foreground">No distributors found.</p>
              )}
            </div>
          </div>

          {!group && (
            <div className="space-y-1.5">
              <Label htmlFor="rate-group-source">Start with prices from</Label>
              <NativeSelect
                id="rate-group-source"
                value={sourceId}
                disabled={!ticked.length || saving}
                onChange={(e) => setSourceId(e.target.value)}
              >
                <NativeSelectOption value="">Pick a distributor</NativeSelectOption>
                {distributors
                  .filter((d) => ticked.includes(d.id))
                  .map((d) => (
                    <NativeSelectOption key={d.id} value={d.id}>{d.name}</NativeSelectOption>
                  ))}
              </NativeSelect>
            </div>
          )}

          {needsPreview && (
            <section aria-label="Price changes" className="space-y-1.5">
              <h4 className="text-sm font-medium">Price changes</h4>
              {preview.isFetching ? (
                <p className="text-sm text-muted-foreground">Checking prices...</p>
              ) : previewReady && !changes.length ? (
                <p className="text-sm text-muted-foreground">No prices will change.</p>
              ) : (
                <ul className="max-h-48 divide-y overflow-y-auto rounded-md border text-sm">
                  {changes.map((change) => (
                    <li key={`${change.customerId}:${change.recipeId}`} className="flex justify-between gap-3 px-3 py-2">
                      <span>{change.customerName}: {change.recipeName}</span>
                      <span className="shrink-0 tabular-nums">{changeText(change)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}

          {leaving.map((member) => (
            <p key={member.id} className="text-sm text-muted-foreground">
              {member.name} will leave the group and keep their current prices.
            </p>
          ))}

          {error && <p role="alert" className="text-sm text-destructive">{error.message}</p>}
          {problem && <p className="text-sm text-muted-foreground">{problem}</p>}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button onClick={save} disabled={!!problem || saving || (needsPreview && !previewReady)}>
            {group ? "Save group" : "Create group"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
```

- [ ] **Step 4: Create `src/components/sales/recipe-rates/rate-group-panel.tsx`**

```tsx
import { useState } from "react";
import { Pencil, Trash2 } from "lucide-react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { useDeleteRateGroup } from "@/hooks/sales/use-rate-groups";
import type { RateGroup } from "@/lib/sales/rate-groups";
import { RateGroupDialog } from "./rate-group-dialog";

const nameList = new Intl.ListFormat("en", { type: "conjunction" });

function groupNote(group: RateGroup, pickedCustomerId: string | null) {
  const picked = group.members.find((member) => member.id === pickedCustomerId);
  if (!picked) {
    return group.members.length
      ? `Members: ${nameList.format(group.members.map((member) => member.name))}. A change here applies to all of them.`
      : "No distributors in this group yet.";
  }
  const others = group.members.filter((member) => member.id !== picked.id).map((member) => member.name);
  return others.length
    ? `${picked.name} shares these rates with ${nameList.format(others)}. A change here applies to all of them.`
    : `${picked.name} is the only distributor in this group.`;
}

export function RateGroupPanel({
  group,
  pickedCustomerId,
  groups,
  distributors,
  canManage,
  onDeleted,
}: {
  group: RateGroup;
  pickedCustomerId: string | null;
  groups: RateGroup[];
  distributors: { id: string; name: string }[];
  canManage: boolean;
  onDeleted: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const remove = useDeleteRateGroup();

  return (
    <div className="flex items-center justify-between gap-3 rounded-xl border bg-muted/20 px-4 py-3">
      <div>
        <p className="text-sm font-semibold">{group.name}</p>
        <p className="text-xs text-muted-foreground">{groupNote(group, pickedCustomerId)}</p>
      </div>
      {canManage && (
        <div className="flex shrink-0 gap-2">
          <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
            <Pencil className="size-3.5 mr-1" />Edit group
          </Button>
          <Button size="sm" variant="ghost" className="text-destructive" onClick={() => setDeleting(true)}>
            <Trash2 className="size-3.5 mr-1" />Delete group
          </Button>
        </div>
      )}

      {editing && (
        <RateGroupDialog
          group={group}
          groups={groups}
          distributors={distributors}
          onClose={() => setEditing(false)}
          onSaved={() => setEditing(false)}
        />
      )}

      <AlertDialog open={deleting} onOpenChange={setDeleting}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {group.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              Members keep their current prices but will no longer change together.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={remove.isPending}
              onClick={() =>
                remove.mutate(group.id, {
                  onSuccess: () => {
                    toast.success("Rate group deleted");
                    onDeleted();
                  },
                  onError: (error) => toast.error(error.message),
                })
              }
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
```

- [ ] **Step 5: Use them in the tab**

The price list is now keyed by its owner. Without the key, a price being typed for one distributor stays open when another is picked, and would be saved to the wrong list.

```diff
--- a/src/components/sales/recipe-rates/recipe-rates-tab.tsx
+++ b/src/components/sales/recipe-rates/recipe-rates-tab.tsx
@@ -7,7 +7,20 @@
 import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
 import { Input } from "@/components/ui/input";
 import { Label } from "@/components/ui/label";
-import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
+import {
+  Select,
+  SelectContent,
+  SelectGroup,
+  SelectItem,
+  SelectLabel,
+  SelectTrigger,
+  SelectValue,
+} from "@/components/ui/select";
+import { useRateGroups } from "@/hooks/sales/use-rate-groups";
+import { useViewerAccess } from "@/hooks/use-viewer-access";
+import { hasPermission } from "@/lib/rbac";
+import { RateGroupDialog } from "./rate-group-dialog";
+import { RateGroupPanel } from "./rate-group-panel";
 import {
   useDeleteEntityRecipeRate,
   useGetEntityRecipeRatesForEntity,
@@ -30,8 +43,27 @@
   const [entityType, setEntityType] = useState<EntityRecipeRateEntityType>("order_booker");
   const [entityId, setEntityId] = useState("");
   const [search, setSearch] = useState("");
+  const [creatingGroup, setCreatingGroup] = useState(false);
+  const { data: viewer } = useViewerAccess();
+  const canManage = !!viewer && hasPermission(viewer.permissions, "sales.config.manage");
+
+  // For distributors, `entityId` holds "group:<id>" or "customer:<id>". A distributor in a
+  // group opens the group's list, because their rates can't change alone.
+  const isDistributor = entityType === "distributor";
+  const { data: groups = [], isSuccess: groupsLoaded, error: groupsError } = useRateGroups(isDistributor);
+  const pickedCustomerId = isDistributor && entityId.startsWith("customer:") ? entityId.slice(9) : null;
+  const activeGroup = !isDistributor
+    ? undefined
+    : pickedCustomerId
+      ? groups.find((group) => group.members.some((member) => member.id === pickedCustomerId))
+      : groups.find((group) => `group:${group.id}` === entityId);
+  const rateEntityType: EntityRecipeRateEntityType = activeGroup ? "distributor_group" : entityType;
   const resolvedEntityId =
-    entityType === "general" ? GENERAL_RECIPE_RATE_ENTITY_ID : entityId;
+    entityType === "general"
+      ? GENERAL_RECIPE_RATE_ENTITY_ID
+      : isDistributor
+        ? (activeGroup?.id ?? pickedCustomerId ?? "")
+        : entityId;
 
   // Fetch distributors or order bookers based on entity type
   const { data: distributors } = useQuery({
@@ -53,7 +85,7 @@
 
   // Fetch configured rates for the selected entity
   const { data: configuredRates } = useGetEntityRecipeRatesForEntity(
-    entityType,
+    rateEntityType,
     resolvedEntityId,
     !!resolvedEntityId,
   );
@@ -87,12 +119,12 @@
     return Array.from(groups.values()).sort((a, b) => a.productName.localeCompare(b.productName));
   }, [recipesList, search]);
 
-  const entityOptions =
-    entityType === "distributor"
-      ? (distributors?.data ?? []).map((d: any) => ({ id: d.id, name: d.name }))
-      : entityType === "order_booker"
-      ? (orderBookers ?? []).map((ob: any) => ({ id: ob.id, name: ob.name }))
-      : [];
+  const distributorOptions: { id: string; name: string }[] = (distributors?.data ?? []).map(
+    (d: any) => ({ id: d.id, name: d.name }),
+  );
+  const orderBookerOptions: { id: string; name: string }[] = (orderBookers ?? []).map(
+    (ob: any) => ({ id: ob.id, name: ob.name }),
+  );
 
   const configuredCount = rateMap.size;
   const totalRecipes = (recipesList ?? []).length;
@@ -107,6 +139,11 @@
             Per-pack price is derived from the carton rate and recipe's containers-per-carton.
           </p>
         </div>
+        {isDistributor && canManage && (
+          <Button size="sm" onClick={() => setCreatingGroup(true)} disabled={!groupsLoaded || !distributors}>
+            <Plus className="size-3.5 mr-1" />New group
+          </Button>
+        )}
       </div>
 
       {/* Entity type + entity selector + search */}
@@ -137,14 +174,40 @@
             <Label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
               {entityType === "distributor" ? "Distributor" : "Order Booker"}
             </Label>
-            <Select value={entityId} onValueChange={setEntityId}>
-              <SelectTrigger>
-                <SelectValue placeholder={`Select ${entityType === "distributor" ? "distributor" : "order booker"}`} />
+            <Select value={entityId} onValueChange={setEntityId} disabled={isDistributor && !groupsLoaded}>
+              <SelectTrigger aria-label={isDistributor ? "Distributor or group" : "Order Booker"}>
+                <SelectValue placeholder={`Select ${isDistributor ? "distributor or group" : "order booker"}`} />
               </SelectTrigger>
               <SelectContent>
-                {entityOptions.map((e) => (
-                  <SelectItem key={e.id} value={e.id}>{e.name}</SelectItem>
-                ))}
+                {!isDistributor ? (
+                  orderBookerOptions.map((e) => (
+                    <SelectItem key={e.id} value={e.id}>{e.name}</SelectItem>
+                  ))
+                ) : (
+                  <>
+                    {groups.length > 0 && (
+                      <SelectGroup>
+                        <SelectLabel>Groups</SelectLabel>
+                        {groups.map((group) => (
+                          <SelectItem key={group.id} value={`group:${group.id}`}>
+                            {group.name} ({group.members.length})
+                          </SelectItem>
+                        ))}
+                      </SelectGroup>
+                    )}
+                    <SelectGroup>
+                      <SelectLabel>Distributors</SelectLabel>
+                      {distributorOptions.map((d) => {
+                        const group = groups.find((g) => g.members.some((member) => member.id === d.id));
+                        return (
+                          <SelectItem key={d.id} value={`customer:${d.id}`}>
+                            {d.name}{group ? ` · ${group.name}` : ""}
+                          </SelectItem>
+                        );
+                      })}
+                    </SelectGroup>
+                  </>
+                )}
               </SelectContent>
             </Select>
           </div>
@@ -163,10 +226,38 @@
         </div>
       </div>
 
+      {groupsError && (
+        <p role="alert" className="text-sm text-destructive">Could not load rate groups. {groupsError.message}</p>
+      )}
+
+      {activeGroup && (
+        <RateGroupPanel
+          group={activeGroup}
+          pickedCustomerId={pickedCustomerId}
+          groups={groups}
+          distributors={distributorOptions}
+          canManage={canManage && !!distributors}
+          onDeleted={() => setEntityId("")}
+        />
+      )}
+
+      {creatingGroup && (
+        <RateGroupDialog
+          group={null}
+          groups={groups}
+          distributors={distributorOptions}
+          onClose={() => setCreatingGroup(false)}
+          onSaved={(id) => {
+            setCreatingGroup(false);
+            setEntityId(`group:${id}`);
+          }}
+        />
+      )}
+
       {!resolvedEntityId ? (
         <div className="text-center text-muted-foreground py-16 border border-dashed rounded-xl">
           <Package className="size-8 mx-auto mb-2 text-muted-foreground/40" />
-          <p className="text-sm">Select a {entityType === "distributor" ? "distributor" : "order booker"} to configure rates.</p>
+          <p className="text-sm">Select {isDistributor ? "a distributor or group" : "an order booker"} to configure rates.</p>
         </div>
       ) : (
         <>
@@ -175,7 +266,8 @@
             <Badge variant="outline" className="text-[10px]">{totalRecipes} total recipes</Badge>
           </div>
 
-          <div className="space-y-2">
+          {/* Keyed by owner so a half-typed price never carries over to another list. */}
+          <div key={`${rateEntityType}:${resolvedEntityId}`} className="space-y-2">
             {groupedRecipes.length === 0 ? (
               <div className="text-center text-muted-foreground py-10 text-sm border border-dashed rounded-xl">
                 No recipes match "{search}".
@@ -187,7 +279,7 @@
                   productName={group.productName}
                   recipes={group.recipes}
                   rateMap={rateMap}
-                  entityType={entityType}
+                  entityType={rateEntityType}
                   entityId={resolvedEntityId}
                 />
               ))
@@ -309,6 +401,7 @@
           setValue("");
           toast.success("Rate removed");
         },
+        onError: (e: any) => toast.error(e.message || "Failed to remove rate"),
       },
     );
   };
```

- [ ] **Step 6: Mock the new hook in the existing page test**

```diff
--- a/src/__tests__/return-reasons-settings.behavior.test.tsx
+++ b/src/__tests__/return-reasons-settings.behavior.test.tsx
@@ -64,6 +64,14 @@
   useGetEntityRecipeRatesForEntity: () => ({ data: [], isLoading: false }),
   useUpsertEntityRecipeRate: () => ({ mutateAsync: vi.fn(), isPending: false }),
   useDeleteEntityRecipeRate: () => ({ mutateAsync: vi.fn(), isPending: false }),
+}));
+
+vi.mock("@/hooks/sales/use-rate-groups", () => ({
+  useRateGroups: () => ({ data: [], isSuccess: true, error: null }),
+  useRateGroupPreview: () => ({ data: [], isSuccess: true, isFetching: false, error: null }),
+  useCreateRateGroup: () => ({ mutate: vi.fn(), isPending: false, error: null }),
+  useUpdateRateGroup: () => ({ mutate: vi.fn(), isPending: false, error: null }),
+  useDeleteRateGroup: () => ({ mutate: vi.fn(), isPending: false }),
 }));
 
 vi.mock("@/server-functions/sales/sales-config-fn", () => ({
```

- [ ] **Step 7: Run the screen tests**

Run: `bun run test src/__tests__/recipe-rates-tab.behavior.test.tsx src/__tests__/return-reasons-settings.behavior.test.tsx`
Expected: PASS, including the 6 new tests.

- [ ] **Step 8: Commit**

```bash
git add src/components/sales/recipe-rates src/__tests__/recipe-rates-tab.behavior.test.tsx src/__tests__/return-reasons-settings.behavior.test.tsx
git commit -m "feat(sales): manage distributor rate groups on the recipe rates tab"
```

---

### Task 6: Final checks

- [ ] **Step 1: Full checks**

Run: `bun run typecheck && bun run test && bun run build`
Expected: no type errors and the build succeeds. If a test fails, run that file on `main` too: fix it only if it passes there, otherwise list it in the report.

- [ ] **Step 2: Database tests that read rates**

Run: `TEST_DATABASE_URL=$TEST_URL bunx vitest run --config vitest.integration.config.ts src/__tests__/integration/rate-groups.test.ts src/__tests__/integration/offline-loose-products.test.ts`
Expected: PASS, 12 tests. Then stop the temporary database: `podman stop titan-rate-groups-pg`

- [ ] **Step 3: Update the code graph**

Run: `graphify update .`

- [ ] **Step 4: One code review of the whole branch** against the spec. Fix what it finds.

- [ ] **Step 5: One browser walkthrough** on the local app and local database (`podman compose up -d`, `bun run db:migrate`, `bun run dev`)
1. Give Ali and Khan different Chips rates. Create a group with both, starting from Ali. The form must show Khan's change before saving.
2. Change Chips on the group. Open Ali, then Khan: both show the new rate and the "shares these rates" note.
3. Start a new invoice for Khan: the Chips rate is the group's.
4. Take Khan out, change the group again: Khan's rate stays.
5. Change a member's type to retailer: they disappear from the group.
6. Delete the group: members keep their prices.
7. Sign in as a user with only the view permission: no group buttons.

- [ ] **Step 6: Report to the user.** Do not merge or push until they ask. On deploy, the migration runs before the new version starts, and every distributor starts with no group.

## Spec coverage

| Spec rules | Task |
|---|---|
| 1 to 4 (groups, one group, unique names, distributors only) | 1 (column, index), 2 (checks) |
| 5, 6 (shared writes, no lone changes) | 2, 3 |
| 7 to 10 (create, join, preview, outdated preview) | 1, 2, 5 |
| 11, 12, 14 (leave, delete, empty group) | 2, 5 |
| 13 (type change) | 1, 3 |
| Concurrency | 2 (locks; not covered by an automated two-connection test) |
| Screen | 4, 5 |
| Invoices and offline | 2 (invoice price test), 6 (offline snapshot test) |
