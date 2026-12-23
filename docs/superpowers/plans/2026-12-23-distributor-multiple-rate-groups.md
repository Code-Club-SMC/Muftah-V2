# Distributors in More Than One Rate Group Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a distributor belong to several rate groups, and refuse any save where two of a distributor's groups would price the same recipe.

**Architecture:** Membership moves from `customers.rate_group_id` to a join table. A pure clash finder in `src/lib/sales/rate-groups.ts` decides whether a group's price list overlaps a distributor's other groups; `rate-groups.server.ts` calls it from every write path under one advisory lock. The Recipe Rates screens read memberships as a list.

**Tech Stack:** TanStack Start server functions, Drizzle ORM (PostgreSQL), React + TanStack Query, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-23-distributor-multiple-rate-groups-design.md`

## Global Constraints

- Migrations come only from `bun run db:generate`; never hand-edit generated SQL, snapshots or the journal.
- Existing memberships are not copied; nobody's price rows change.
- Clash error wording: `<Distributor> can't be in both <Group A> and <Group B>: both price <Recipe> (Rs <a> and Rs <b>).`
- Run only the tests for touched code; no full suite, no full typecheck unless asked.
- Browser walkthrough once, after all tasks.

---

### Task 1: Membership table and clash finder

**Files:**
- Modify: `src/db/schemas/sales-schema.ts` (drop `rateGroupId` and its index from `customers`; add `distributorRateGroupMembers` after `customers`)
- Generate: `src/db/migrations/*` via `bun run db:generate`
- Modify: `src/lib/sales/rate-groups.ts` (add `findGroupClash`; replace `customerTypeUpdate` with `leavesRateGroups`)
- Test: `src/__tests__/rate-groups.test.ts`

**Interfaces:**
- Produces: `distributorRateGroupMembers` table `{ groupId, customerId, createdAt }`, PK `(groupId, customerId)`, both FKs cascade.
- Produces: `type PricedGroup = { id: string; name: string; rates: RateLine[] }`
- Produces: `findGroupClash(input: { customerName: string; group: PricedGroup; others: PricedGroup[]; recipeName: (id: string) => string }): string | null`
- Produces: `leavesRateGroups(customerType: string): boolean`

- [ ] **Step 1: Write the failing tests** in `src/__tests__/rate-groups.test.ts`:

```ts
it("finds a recipe priced by two of a distributor's groups", () => {
  const lahore = { id: "g1", name: "Lahore A", rates: [{ recipeId: "r1", pricePerCarton: "2100" }] };
  const karachi = { id: "g2", name: "Karachi B", rates: [{ recipeId: "r1", pricePerCarton: "2050" }, { recipeId: "r2", pricePerCarton: "900" }] };
  expect(findGroupClash({ customerName: "Ali Traders", group: karachi, others: [lahore], recipeName: () => "Nice Dishwash 495 ml" }))
    .toBe("Ali Traders can't be in both Karachi B and Lahore A: both price Nice Dishwash 495 ml (Rs 2,050.00 and Rs 2,100.00).");
});
it("allows groups that price different recipes", () => {
  const a = { id: "g1", name: "A", rates: [{ recipeId: "r1", pricePerCarton: "1" }] };
  const b = { id: "g2", name: "B", rates: [{ recipeId: "r2", pricePerCarton: "1" }] };
  expect(findGroupClash({ customerName: "X", group: b, others: [a], recipeName: (id) => id })).toBeNull();
});
it("takes a customer out of every group when they stop being a distributor", () => {
  expect(leavesRateGroups("retailer")).toBe(true);
  expect(leavesRateGroups("distributor")).toBe(false);
});
```

- [ ] **Step 2: Run** `bunx vitest run src/__tests__/rate-groups.test.ts` — expect FAIL (functions missing).

- [ ] **Step 3: Implement** in `rate-groups.ts`:

```ts
export type PricedGroup = { id: string; name: string; rates: RateLine[] };

const rupees = (value: string) =>
  `Rs ${Number(value).toLocaleString("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** The first recipe `group` prices that one of the distributor's other groups also prices. */
export function findGroupClash(input: { customerName: string; group: PricedGroup; others: PricedGroup[]; recipeName: (id: string) => string }): string | null {
  for (const line of input.group.rates) {
    for (const other of input.others) {
      if (other.id === input.group.id) continue;
      const theirs = other.rates.find((rate) => rate.recipeId === line.recipeId);
      if (theirs) {
        return `${input.customerName} can't be in both ${input.group.name} and ${other.name}: both price ${input.recipeName(line.recipeId)} (${rupees(line.pricePerCarton)} and ${rupees(theirs.pricePerCarton)}).`;
      }
    }
  }
  return null;
}

/** Only distributors can be in a rate group. */
export const leavesRateGroups = (customerType: string) => customerType !== "distributor";
```

Schema (after `customers`):

```ts
export const distributorRateGroupMembers = pgTable(
  "distributor_rate_group_members",
  {
    groupId: text("group_id").notNull().references(() => distributorRateGroups.id, { onDelete: "cascade" }),
    customerId: text("customer_id").notNull().references(() => customers.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.groupId, table.customerId] }),
    index("distributor_rate_group_members_customer_idx").on(table.customerId),
  ],
);
```

- [ ] **Step 4: Generate the migration**: `bun run db:generate`; check it creates the table and drops `customers.rate_group_id`.
- [ ] **Step 5: Run** the test file again — expect PASS. Commit.

### Task 2: Server logic on the join table, with clash checks

**Files:**
- Modify: `src/lib/sales/rate-groups.server.ts`
- Modify: `src/lib/sales/rate-groups.ts` (`RateGroupPreviewInput` gains `name?: string`)
- Modify: `src/server-functions/sales/rate-groups-fn.ts` (preview accepts `name`)
- Modify: `src/server-functions/sales/customers-fn.ts` (type change leaves all groups)
- Modify: `src/server-functions/sales/delete-distributor-fn.ts` (audit lists group names)
- Test: `src/__tests__/integration/rate-groups.test.ts`

**Interfaces:**
- Consumes: `distributorRateGroupMembers`, `findGroupClash`, `leavesRateGroups`.
- Produces: unchanged exports `listRateGroupsCore`, `previewRateGroupCore`, `createRateGroupCore`, `updateRateGroupCore`, `deleteRateGroupCore`, `saveRateCore`, `removeRateCore`.

Changes:
1. `lockAllGroups(tx)`: `await tx.execute(sql\`select pg_advisory_xact_lock(hashtext('distributor_rate_groups'))\`)`, called first in create, update, delete and in `saveRateCore`/`removeRateCore`.
2. `lockMembers(tx, groupId)`: customers whose id is in the group's member rows, ordered by id, `for update`.
3. `lockCustomers` no longer selects `rateGroupId`; `assertCanJoin` only checks the customer type.
4. `assertNoClash(tx, { groupId, groupName, rates, customerIds })`: loads each customer's other groups and their rates, then throws `findGroupClash(...)`'s message for the first clash.
5. Preview, create and update call `assertNoClash` for staying + joining members with the target list. Create/update write member rows (`onConflictDoNothing`) and delete rows for `removeIds`.
6. `saveRateCore` on a `distributor_group` owner calls `assertNoClash` with just the saved line. On a `distributor` owner, `lockRateOwners` refuses when any of the customer's groups prices the recipe, naming that group.
7. `listRateGroupsCore` reads members through the join table.
8. `customers-fn`: when `customerType` changes to a non-distributor, delete that customer's member rows.

Integration tests (run with the `titan_test` DB, see `src/__tests__/integration/rate-groups.test.ts` setup):
- joins a second group that prices other recipes;
- refuses joining a group that prices the same recipe, with the exact message;
- refuses adding a group price that a member's other group already has;
- leaving one group keeps the other group's prices;
- deleting a group keeps member price rows.

- [ ] Write the tests, run them (fail), implement, run them (pass), commit.

### Task 3: Screens

**Files:**
- Modify: `src/components/sales/recipe-rates/rate-group-dialog.tsx`
- Modify: `src/components/sales/recipe-rates/recipe-rates-tab.tsx`
- Modify: `src/components/sales/recipe-rates/rate-group-panel.tsx`

Changes:
1. Dialog: a distributor in other groups can be ticked; the row says "Also in A, B". The preview sends `name`.
2. Tab dropdown: `Ali Traders · Lahore A, Karachi B`.
3. Picking a distributor opens their own list. Each recipe priced by one of their groups is marked with that group's name, and edits go to that group. A line lists their groups, and each name opens that group.
4. Panel shows only for a picked group (no member-specific note).

- [ ] Implement, run the touched component tests, commit.

### Task 4: Walkthrough and ship

- [ ] Local browser walkthrough: two groups, join without clash, join with clash (error shown), add clashing price (error shown), distributor view marks group lines.
- [ ] Commit; push to main on the user's say-so.
