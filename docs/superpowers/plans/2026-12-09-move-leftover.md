# Move Leftover Between Batches Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Per the user's standing preference, do **not** run a review or browser walkthrough after each task. Do one review and one browser walkthrough after all tasks are done.

**Goal:** Let an operator or manager move leftover bulk (e.g. 2 kg with no pack size) from a completed batch to another batch of the same formula, carrying its chemical cost, with undo and full history in the packing screen and the activity timeline.

**Architecture:** A new table `batch_leftover_moves` records each move (kg, cost, a snapshot for undo). A small server helper sums received and moved kg/cost per batch. Packing availability, "bulk used", the packing cost split and the factory floor stock all read those sums, so batch produced, yield and mixing figures never change. The move's cost uses the same cumulative split as packing (`chemicalShare`), so each batch's packs plus moves always add up to its cost. Activity entries are written by the server functions after the transaction commits.

**Tech Stack:** TanStack Start server functions, Drizzle ORM + PostgreSQL, React + shadcn/ui, TanStack Query, big.js, zod, Vitest (+ Testing Library).

**Spec:** `docs/superpowers/specs/2026-12-09-move-leftover-design.md`

**Builds on:** branch `feat/format-card-materials-and-edit-produced` (keep working on this branch).

## Global Constraints

- Never hand-edit files under `src/db/migrations/`. Change the schema, then run `bun run db:generate`.
- Production has real data. Schema changes are additive only (one new table).
- Use Podman, never Docker, for local Postgres (port 5433).
- Do not touch order booker self-service routes.
- Quantities: 3 decimals. Money: 2 decimals. Use big.js, never JS floats, for kg and money.
- UI copy: plain, short words.
- Activity entries only after the database change commits (spec rule 20).
- After all code changes, run `graphify update .`.

## One change from the spec's data table

The table gets one more column, `receiver_used_at_move` numeric(12,3): the receiving batch's "bulk used" (packed + packing loss + reserved jobs + moved out) at the moment of the move. Undo is allowed only while the receiver's bulk used still equals it. This implements spec rule 15 ("no packing and no move out since the move arrived") without comparing timestamps, which are all equal inside one transaction and unreliable at millisecond level.

## File Structure

| File | Change | Responsibility |
|---|---|---|
| `src/db/schemas/production-schema.ts` | Modify | `batchLeftoverMoves` table |
| `src/lib/production/leftover-moves.server.ts` | Create | `leftoverTotals`, `leftoverFor`: received/moved kg and cost per batch |
| `src/server-functions/manufacturing/packaging/batch-packing-core.server.ts` | Modify | `bulkUsed`, `packingAvailability` (adds received, subtracts moved), `chemicalShare` (shared cost split) |
| `src/server-functions/manufacturing/mixing/edit-batch-produced-core.server.ts` | Modify | Use `bulkUsed`; return activity entries instead of logging |
| `src/server-functions/manufacturing/mixing/edit-batch-produced-fn.ts` | Modify | Log activity after commit |
| `src/server-functions/inventory/factory-floor/get-factory-floor-stocks-fn.ts` | Modify | Include received and moved kg in unpacked bulk |
| `src/server-functions/manufacturing/packaging/move-leftover-core.server.ts` | Create | Move and undo rules and writes |
| `src/server-functions/manufacturing/packaging/move-leftover-fn.ts` | Create | `moveLeftoverFn`, `undoLeftoverMoveFn` |
| `src/server-functions/manufacturing/packaging/get-batch-packing-context-fn.ts` | Modify | `packedBulk` from `bulkUsed`; `leftover` block (moves out, moves in, target batches) |
| `src/hooks/manufacturing/packaging/use-batch-packing.ts` | Modify | `useMoveLeftover`, `useUndoLeftoverMove` |
| `src/components/packaging/leftover-moves.tsx` | Create | History lines, undo, move form |
| `src/components/packaging/batch-packing-form.tsx` | Modify | Render `LeftoverMoves` under the summary |
| `src/__tests__/integration/move-leftover.test.ts` | Create | DB tests |
| `src/__tests__/leftover-activity-after-commit.test.ts` | Create | Source test: activity logged in fn files only |
| `src/__tests__/batch-packing-form.behavior.test.tsx` | Modify | Screen tests |
| `src/__tests__/production-cost-visibility.test.ts` | Modify | Fake query `groupBy`, mock `bulkUsed` |

---

### Task 1: History table for moves

**Files:**
- Modify: `src/db/schemas/production-schema.ts` (add after the `mixingOutputCorrections` table)
- Generated: `src/db/migrations/0041_*.sql` (or the next number), snapshot, journal

**Interfaces:**
- Produces: `batchLeftoverMoves` table export with columns `id, fromMixingRunId, toMixingRunId, quantity, chemicalCost, receiverUsedAtMove, reason, actorId, createdAt, undoneAt, undoneById`. Exported from `@/db` through the existing production schema spread.

- [ ] **Step 1: Add the table**

In `production-schema.ts`, right after the `mixingOutputCorrections` definition, add:

```ts
// Leftover bulk moved from one batch to another of the same formula, with its chemical cost.
// receiverUsedAtMove is the receiving batch's bulk used at the move; undo needs it unchanged.
export const batchLeftoverMoves = pgTable("batch_leftover_moves", {
  id: text("id").primaryKey().$defaultFn(() => createId()),
  fromMixingRunId: text("from_mixing_run_id").notNull().references(() => mixingRuns.id),
  toMixingRunId: text("to_mixing_run_id").notNull().references(() => mixingRuns.id),
  quantity: decimal("quantity", { precision: 12, scale: 3 }).notNull(),
  chemicalCost: decimal("chemical_cost", { precision: 12, scale: 2 }).notNull(),
  receiverUsedAtMove: decimal("receiver_used_at_move", { precision: 12, scale: 3 }).notNull(),
  reason: text("reason").notNull(),
  actorId: text("actor_id").notNull().references(() => user.id),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  undoneAt: timestamp("undone_at"),
  undoneById: text("undone_by_id").references(() => user.id),
}, t => ({
  fromIdx: index("batch_leftover_moves_from_idx").on(t.fromMixingRunId, t.createdAt),
  toIdx: index("batch_leftover_moves_to_idx").on(t.toMixingRunId, t.createdAt),
}));
```

- [ ] **Step 2: Generate and check the migration**

Run: `bun run db:generate`
Expected: one new SQL file with only `CREATE TABLE "batch_leftover_moves"`, four foreign keys and two indexes. If anything else appears, stop and report it. Do not edit it.

- [ ] **Step 3: Apply locally and to the test database**

Run: `podman compose up -d && bun run db:migrate`
Expected: applies with no error.

If a test database exists (e.g. `titan_edit_produced_test` on the same server), apply there too:
`DATABASE_URL=$TEST_URL npx drizzle-kit migrate`

- [ ] **Step 4: Commit**

```bash
git add src/db/schemas/production-schema.ts src/db/migrations
git commit -m "feat(db): table for leftover bulk moved between batches"
```

---

### Task 2: Received and moved kg in availability, bulk used, cost split and factory floor

**Files:**
- Create: `src/lib/production/leftover-moves.server.ts`
- Modify: `src/server-functions/manufacturing/packaging/batch-packing-core.server.ts` (`packingAvailability` ~line 41, the cost block ~lines 144-154)
- Modify: `src/server-functions/manufacturing/mixing/edit-batch-produced-core.server.ts` (the `used` line)
- Modify: `src/server-functions/manufacturing/packaging/get-batch-packing-context-fn.ts` (`packedBulk`)
- Modify: `src/server-functions/inventory/factory-floor/get-factory-floor-stocks-fn.ts` (the `mixedBulk` calculation ~line 60-80)
- Modify: `src/__tests__/production-cost-visibility.test.ts`
- Test: `src/__tests__/integration/move-leftover.test.ts` (created here, extended in Task 3)

**Interfaces:**
- Consumes: `batchLeftoverMoves` (Task 1).
- Produces:
  - `type LeftoverTotals = { receivedQty: Big; receivedCost: Big; movedQty: Big; movedCost: Big }`
  - `leftoverTotals(reader: Pick<typeof db, "select">, runIds: string[]): Promise<Map<string, LeftoverTotals>>` (every id present, zeros when none)
  - `leftoverFor(reader, runId: string): Promise<LeftoverTotals>`
  - `bulkUsed(tx: Tx, runId: string): Promise<Big>`: reserved allocations (not cancelled) + packing loss + moved out
  - `packingAvailability(tx, run): Promise<Big>`: produced + received − `bulkUsed`
  - `chemicalShare(tx: Tx, run: typeof mixingRuns.$inferSelect, bulk: Big): Promise<Big>`: the cumulative chemical cost for taking `bulk` more kg, 2 decimals, never below 0

- [ ] **Step 1: Write the failing integration test**

Create `src/__tests__/integration/move-leftover.test.ts`. It inserts moves directly (the move core comes in Task 3):

```ts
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
```

- [ ] **Step 2: Run it to check it fails**

Run: `TEST_DATABASE_URL=$TEST_URL DATABASE_URL=$TEST_URL bun run test src/__tests__/integration/move-leftover.test.ts`
Expected: FAIL (`bulkUsed` is not exported; availability ignores moves). Without a test database the suite skips; say so in the task report.

- [ ] **Step 3: The totals helper**

Create `src/lib/production/leftover-moves.server.ts`:

```ts
import Big from "big.js";
import { and, inArray, isNull, sql } from "drizzle-orm";
import type { db } from "@/db";
import { batchLeftoverMoves } from "@/db/schemas/production-schema";

type Reader = Pick<typeof db, "select">;
export type LeftoverTotals = { receivedQty: Big; receivedCost: Big; movedQty: Big; movedCost: Big };
const none = (): LeftoverTotals => ({ receivedQty: new Big(0), receivedCost: new Big(0), movedQty: new Big(0), movedCost: new Big(0) });

// Kg and chemical cost each batch received from, and moved to, other batches. Undone moves don't count.
export async function leftoverTotals(reader: Reader, runIds: string[]) {
  const totals = new Map(runIds.map((id) => [id, none()]));
  if (!runIds.length) return totals;
  const live = isNull(batchLeftoverMoves.undoneAt);
  const qty = sql<string>`sum(${batchLeftoverMoves.quantity})`;
  const cost = sql<string>`sum(${batchLeftoverMoves.chemicalCost})`;
  const incoming = await reader.select({ runId: batchLeftoverMoves.toMixingRunId, qty, cost }).from(batchLeftoverMoves)
    .where(and(inArray(batchLeftoverMoves.toMixingRunId, runIds), live)).groupBy(batchLeftoverMoves.toMixingRunId);
  const outgoing = await reader.select({ runId: batchLeftoverMoves.fromMixingRunId, qty, cost }).from(batchLeftoverMoves)
    .where(and(inArray(batchLeftoverMoves.fromMixingRunId, runIds), live)).groupBy(batchLeftoverMoves.fromMixingRunId);
  for (const row of incoming) Object.assign(totals.get(row.runId)!, { receivedQty: new Big(row.qty), receivedCost: new Big(row.cost) });
  for (const row of outgoing) Object.assign(totals.get(row.runId)!, { movedQty: new Big(row.qty), movedCost: new Big(row.cost) });
  return totals;
}

export async function leftoverFor(reader: Reader, runId: string) {
  return (await leftoverTotals(reader, [runId])).get(runId)!;
}
```

If TypeScript refuses a transaction for `Pick<typeof db, "select">`, widen the type to `Pick<typeof db, "select"> | Pick<Tx, "select">` with `type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];`. Do not use `any`.

- [ ] **Step 4: Bulk used, availability and the shared cost split**

In `batch-packing-core.server.ts`, add `import { leftoverFor } from "@/lib/production/leftover-moves.server";` and replace `packingAvailability` with:

```ts
// Bulk already taken from a batch: reserved by packing (saved packs and legacy jobs), packing loss, and moved to other batches.
export async function bulkUsed(tx: Tx, runId: string) {
  const [reserved] = await tx.select({ amount: sql<string>`coalesce(sum(${packagingAllocations.allocatedBulkQuantity}), 0)` }).from(packagingAllocations).where(and(eq(packagingAllocations.mixingRunId, runId), ne(packagingAllocations.status, "cancelled")));
  const [loss] = await tx.select({ amount: sql<string>`coalesce(sum(${batchPackingReceipts.lossBulk}), 0)` }).from(batchPackingReceipts).where(eq(batchPackingReceipts.mixingRunId, runId));
  const leftover = await leftoverFor(tx, runId);
  return new Big(reserved.amount).plus(loss.amount).plus(leftover.movedQty);
}
// What is left to pack: produced plus leftover received, minus everything already used.
export async function packingAvailability(tx: Tx, run: typeof mixingRuns.$inferSelect) {
  const leftover = await leftoverFor(tx, run.id);
  return new Big(run.actualBulkProduced ?? 0).plus(leftover.receivedQty).minus(await bulkUsed(tx, run.id));
}
// Chemical cost for taking `bulk` more kg from a batch, split cumulatively so the batch cost always adds up.
// The pool is the batch's own cost and kg plus leftover received, minus legacy jobs that keep their own cost.
// Earlier packs and moves out are "prior". After batch produced goes up, prior may already hold more than
// its new share: this taking then costs 0 and later ones catch up.
export async function chemicalShare(tx: Tx, run: typeof mixingRuns.$inferSelect, bulk: Big) {
  const [legacy] = await tx.select({ bulk: sql<string>`coalesce(sum(${packagingAllocations.allocatedBulkQuantity}), 0)`, cost: sql<string>`coalesce(sum(${packagingAllocations.allocatedChemicalCost}), 0)` }).from(packagingAllocations).where(and(eq(packagingAllocations.mixingRunId, run.id), ne(packagingAllocations.status, "cancelled"), isNull(packagingAllocations.packingReceiptId)));
  const [prior] = await tx.select({ bulk: sql<string>`coalesce(sum(${batchPackingReceipts.bulkConsumed} + ${batchPackingReceipts.lossBulk}), 0)`, cost: sql<string>`coalesce(sum((${batchPackingReceipts.costAudit}->>'chemicalCost')::numeric), 0)` }).from(batchPackingReceipts).where(eq(batchPackingReceipts.mixingRunId, run.id));
  const leftover = await leftoverFor(tx, run.id);
  const remainingCost = new Big(run.totalChemicalCost ?? 0).plus(leftover.receivedCost).minus(legacy.cost);
  const remainingBulk = new Big(run.actualBulkProduced ?? 0).plus(leftover.receivedQty).minus(legacy.bulk);
  if (remainingCost.lt(0)) throw new Error("Existing packing cost reservations require reconciliation before recording packing");
  const priorBulk = new Big(prior.bulk).plus(leftover.movedQty);
  const priorCost = new Big(prior.cost).plus(leftover.movedCost);
  const owed = remainingCost.times(priorBulk.plus(bulk)).div(remainingBulk).round(2).minus(priorCost);
  return owed.lt(0) ? new Big(0) : owed;
}
```

Then in `recordBatchPackingCore`, delete the block from `// Legacy jobs retain their reserved bulk and cost.` through `const chemicalTotal = owed.lt(0) ? new Big(0) : owed;` (the `legacy`, `prior`, `remainingCost`, `remainingBulk`, the throw, the comment and `owed`), and put in its place:

```ts
  const chemicalTotal = await chemicalShare(tx, run, consumed.plus(lossBulk));
```

Check with grep that `legacy.`, `prior.`, `remainingCost` and `remainingBulk` no longer appear in `recordBatchPackingCore`.

- [ ] **Step 5: Edit batch produced uses bulk used**

In `edit-batch-produced-core.server.ts`:
- change the import to `import { authorizePacking, bulkUsed, type PackingActor } from "@/server-functions/manufacturing/packaging/batch-packing-core.server";`
- replace `const used = previous.minus(await packingAvailability(tx, run));` with `const used = await bulkUsed(tx, run.id);`

- [ ] **Step 6: Packing context's packed amount**

In `get-batch-packing-context-fn.ts`, import `bulkUsed` next to `packingAvailability`, and replace
`packedBulk: new Big(run.actualBulkProduced ?? 0).minus(available).toFixed(3),`
with
`packedBulk: (await bulkUsed(tx, run.id)).toFixed(3),`
Remove the `Big` import if nothing else in the file uses it.

- [ ] **Step 7: Factory floor stock**

In `get-factory-floor-stocks-fn.ts`, add `import { leftoverTotals } from "@/lib/production/leftover-moves.server";`. Right after the `batches` query and before `const mixedBulk = ...`, add:

```ts
    const leftover = await leftoverTotals(db, batches.map((batch) => batch.id));
```

and change the `remaining` line inside `mixedBulk` to:

```ts
      // Same rule as packing: produced plus leftover received, minus reserved, packing loss and leftover moved out.
      const moves = leftover.get(batch.id)!;
      const remaining = new Big(batch.actualBulkProduced ?? 0).plus(moves.receivedQty).minus(reserved).minus(loss).minus(moves.movedQty);
```

- [ ] **Step 8: Keep the cost visibility test's fakes in step**

In `src/__tests__/production-cost-visibility.test.ts`:
- in the fake query object (where `query.limit = () => query;` is), add `query.groupBy = () => query;`
- in the `batch-packing-core.server` mock, add `bulkUsed: async () => new (await import("big.js")).default("0"),`

- [ ] **Step 9: Run the tests**

Run: `TEST_DATABASE_URL=$TEST_URL DATABASE_URL=$TEST_URL bun run test src/__tests__/integration/move-leftover.test.ts src/__tests__/integration/edit-batch-produced.test.ts src/__tests__/integration/batch-packing.test.ts`
Expected: PASS.
Run: `bun run test src/__tests__/production-cost-visibility.test.ts src/__tests__/batch-packing-form.behavior.test.tsx && bun run typecheck`
Expected: PASS, no type errors. Also run any factory floor tests: `bun run test factory-floor`.

- [ ] **Step 10: Commit**

```bash
git add src/lib/production/leftover-moves.server.ts src/server-functions/manufacturing/packaging/batch-packing-core.server.ts src/server-functions/manufacturing/mixing/edit-batch-produced-core.server.ts src/server-functions/manufacturing/packaging/get-batch-packing-context-fn.ts src/server-functions/inventory/factory-floor/get-factory-floor-stocks-fn.ts src/__tests__/production-cost-visibility.test.ts src/__tests__/integration/move-leftover.test.ts
git commit -m "feat(production): count leftover received and moved in availability and cost"
```

---

### Task 3: Move and undo on the server, with activity after commit

**Files:**
- Create: `src/server-functions/manufacturing/packaging/move-leftover-core.server.ts`
- Create: `src/server-functions/manufacturing/packaging/move-leftover-fn.ts`
- Modify: `src/server-functions/manufacturing/mixing/edit-batch-produced-core.server.ts` (return activity, stop logging)
- Modify: `src/server-functions/manufacturing/mixing/edit-batch-produced-fn.ts` (log after commit)
- Test: `src/__tests__/integration/move-leftover.test.ts` (extend)
- Test: `src/__tests__/leftover-activity-after-commit.test.ts` (create)

**Interfaces:**
- Consumes: `batchLeftoverMoves` (Task 1); `bulkUsed`, `packingAvailability`, `chemicalShare`, `authorizePacking`, `PackingActor` (Task 2); `LogActivityParams`, `logActivityQuiet` from `@/lib/activity-logger.server`.
- Produces:
  - `moveLeftoverSchema` (zod): `{ fromMixingRunId: string; toMixingRunId: string; quantity: string; reason: string }`
  - `moveLeftoverCore(tx, input, actor: PackingActor & { name: string }): Promise<{ success: true; moveId: string; fromMixingRunId: string; toMixingRunId: string; activity: LogActivityParams[] }>`
  - `undoLeftoverMoveSchema`: `{ moveId: string }`
  - `undoLeftoverMoveCore(tx, input, actor): Promise<{ success: true; fromMixingRunId: string; toMixingRunId: string; activity: LogActivityParams[] }>`
  - `moveLeftoverFn`, `undoLeftoverMoveFn` (POST). Each returns the core result **without** `activity`, after logging it.
  - `editBatchProducedCore` now also returns `activity: LogActivityParams[]`; `editBatchProducedFn` returns `{ success, mixingRunId, produced }` as before.

- [ ] **Step 1: Write the failing integration tests**

Append to `src/__tests__/integration/move-leftover.test.ts` (add `moveLeftoverCore, undoLeftoverMoveCore` to the imports from `@/server-functions/manufacturing/packaging/move-leftover-core.server`):

```ts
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
    await expect(undoLeftoverMoveCore(tx, { moveId: first.moveId }, as(f))).rejects.toThrow("This move is already undone.");

    const second = await moveLeftoverCore(tx, { fromMixingRunId: f.run.id, toMixingRunId: b.id, quantity: "2", reason }, as(f));
    await record(tx, loose(f, b.id, 1), f.actor);
    await expect(undoLeftoverMoveCore(tx, { moveId: second.moveId }, as(f)))
      .rejects.toThrow(`Batch ${b.batchId} already packed after this move. Move the kg back instead.`);
  }));
});
```

Also add `formulas` to the production-schema import at the top of the file.

Create `src/__tests__/leftover-activity-after-commit.test.ts`:

```ts
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(`src/server-functions/${path}`, "utf8");

// Activity must be written only after the database change commits (spec rule 20).
describe("activity is logged after commit", () => {
  it.each([
    ["manufacturing/packaging/move-leftover-core.server.ts", "manufacturing/packaging/move-leftover-fn.ts"],
    ["manufacturing/mixing/edit-batch-produced-core.server.ts", "manufacturing/mixing/edit-batch-produced-fn.ts"],
  ])("%s returns activity and %s logs it after the transaction", (core, fn) => {
    expect(read(core)).not.toContain("logActivity");
    const source = read(fn);
    expect(source).toContain("logActivityQuiet");
    expect(source.indexOf("await db.transaction")).toBeLessThan(source.indexOf("logActivityQuiet)"));
  });
});
```

- [ ] **Step 2: Run them to check they fail**

Run: `TEST_DATABASE_URL=$TEST_URL DATABASE_URL=$TEST_URL bun run test src/__tests__/integration/move-leftover.test.ts src/__tests__/leftover-activity-after-commit.test.ts`
Expected: FAIL (core module missing; the edit produced core still logs).

- [ ] **Step 3: Write the move and undo core**

Create `src/server-functions/manufacturing/packaging/move-leftover-core.server.ts`:

```ts
import Big from "big.js";
import { eq, inArray } from "drizzle-orm";
import { z } from "zod";
import type { db } from "@/db";
import { batchLeftoverMoves, mixingRuns } from "@/db/schemas/production-schema";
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
  const quantity = new Big(data.quantity);
  if (quantity.lte(0)) throw new Error("Enter more than 0 kg.");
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
      entry(actor, from, "leftover_moved", `Moved ${kg} leftover from batch ${from.batchId} to batch ${to.batchId}: ${data.reason}`),
      entry(actor, to, "leftover_received", `Batch ${to.batchId} received ${kg} leftover from batch ${from.batchId}: ${data.reason}`),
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
  if (!(await bulkUsed(tx, to.id)).eq(move.receiverUsedAtMove)) throw new Error(`Batch ${to.batchId} already packed after this move. Move the kg back instead.`);
  await tx.update(batchLeftoverMoves).set({ undoneAt: new Date(), undoneById: actor.id }).where(eq(batchLeftoverMoves.id, move.id));
  const kg = `${new Big(move.quantity).toString()} ${from.bulkUnit}`;
  const description = `Undid moving ${kg} leftover from batch ${from.batchId} to batch ${to.batchId}`;
  return {
    success: true as const, fromMixingRunId: from.id, toMixingRunId: to.id,
    activity: [entry(actor, from, "leftover_move_undone", description), entry(actor, to, "leftover_move_undone", description)],
  };
}
```

- [ ] **Step 4: Server functions that log after commit**

Create `src/server-functions/manufacturing/packaging/move-leftover-fn.ts`:

```ts
import { createServerFn } from "@tanstack/react-start";
import { db } from "@/db";
import { logActivityQuiet } from "@/lib/activity-logger.server";
import { requireAuthMiddleware } from "@/lib/middlewares";
import { moveLeftoverCore, moveLeftoverSchema, undoLeftoverMoveCore, undoLeftoverMoveSchema } from "./move-leftover-core.server";

export const moveLeftoverFn = createServerFn({ method: "POST" })
  .middleware([requireAuthMiddleware])
  .inputValidator(moveLeftoverSchema)
  .handler(async ({ data, context }) => {
    const actor = { id: context.session.user.id, name: context.session.user.name, permissions: context.authContext.permissions };
    const { activity, ...result } = await db.transaction(tx => moveLeftoverCore(tx, data, actor));
    await Promise.all(activity.map(logActivityQuiet));
    return result;
  });

export const undoLeftoverMoveFn = createServerFn({ method: "POST" })
  .middleware([requireAuthMiddleware])
  .inputValidator(undoLeftoverMoveSchema)
  .handler(async ({ data, context }) => {
    const actor = { id: context.session.user.id, name: context.session.user.name, permissions: context.authContext.permissions };
    const { activity, ...result } = await db.transaction(tx => undoLeftoverMoveCore(tx, data, actor));
    await Promise.all(activity.map(logActivityQuiet));
    return result;
  });
```

- [ ] **Step 5: Edit batch produced logs after commit too**

In `edit-batch-produced-core.server.ts`:
- replace `import { logActivityQuiet } from "@/lib/activity-logger.server";` with `import type { LogActivityParams } from "@/lib/activity-logger.server";`
- delete the `logActivityQuiet({ ... });` call, and change the return to:

```ts
  const activity: LogActivityParams[] = [{
    module: "manufacturing", action: "updated", entityType: "mixing_run", entityId: run.id, entityLabel: run.batchId,
    actorId: actor.id, actorName: actor.name,
    description: `Changed batch produced from ${previous.toFixed(3)} to ${produced.toFixed(3)} ${run.bulkUnit} for mixing batch ${run.batchId}: ${data.reason}`,
  }];
  return { success: true as const, mixingRunId: run.id, produced: produced.toFixed(3), activity };
```

Replace `edit-batch-produced-fn.ts` with:

```ts
import { createServerFn } from "@tanstack/react-start";
import { db } from "@/db";
import { logActivityQuiet } from "@/lib/activity-logger.server";
import { requireAuthMiddleware } from "@/lib/middlewares";
import { editBatchProducedCore, editBatchProducedSchema } from "./edit-batch-produced-core.server";

export const editBatchProducedFn = createServerFn({ method: "POST" })
  .middleware([requireAuthMiddleware])
  .inputValidator(editBatchProducedSchema)
  .handler(async ({ data, context }) => {
    const actor = { id: context.session.user.id, name: context.session.user.name, permissions: context.authContext.permissions };
    const { activity, ...result } = await db.transaction(tx => editBatchProducedCore(tx, data, actor));
    await Promise.all(activity.map(logActivityQuiet));
    return result;
  });
```

- [ ] **Step 6: Run the tests**

Run: `TEST_DATABASE_URL=$TEST_URL DATABASE_URL=$TEST_URL bun run test src/__tests__/integration/move-leftover.test.ts src/__tests__/integration/edit-batch-produced.test.ts src/__tests__/leftover-activity-after-commit.test.ts`
Expected: PASS.
Run: `bun run typecheck`
Expected: no errors.

- [ ] **Step 7: Commit**

```bash
git add src/server-functions/manufacturing/packaging/move-leftover-core.server.ts src/server-functions/manufacturing/packaging/move-leftover-fn.ts src/server-functions/manufacturing/mixing/edit-batch-produced-core.server.ts src/server-functions/manufacturing/mixing/edit-batch-produced-fn.ts src/__tests__/integration/move-leftover.test.ts src/__tests__/leftover-activity-after-commit.test.ts
git commit -m "feat(production): move leftover between batches, with undo and activity after commit"
```

---

### Task 4: Move leftover on the packing screen

**Files:**
- Modify: `src/server-functions/manufacturing/packaging/get-batch-packing-context-fn.ts`
- Modify: `src/hooks/manufacturing/packaging/use-batch-packing.ts`
- Create: `src/components/packaging/leftover-moves.tsx`
- Modify: `src/components/packaging/batch-packing-form.tsx` (right after the summary `</dl>`, ~line 488)
- Test: `src/__tests__/batch-packing-form.behavior.test.tsx`

**Interfaces:**
- Consumes: `moveLeftoverFn`, `undoLeftoverMoveFn` (Task 3); `bulkUsed` (Task 2); `batchLeftoverMoves` (Task 1).
- Produces:
  - Context field `leftover: { out: LeftoverOut[]; in: LeftoverIn[]; targets: { id: string; batchId: string; status: string }[] }` with
    `LeftoverOut = { id: string; toBatchId: string; quantity: string; reason: string; by: string; undoneBy: string | null; canUndo: boolean }` (newest first, undone included) and
    `LeftoverIn = { id: string; fromBatchId: string; quantity: string; reason: string; by: string }` (newest first, undone left out).
  - `useMoveLeftover()`, `useUndoLeftoverMove()`: mutations that refresh both batches on success.
  - `LeftoverMoves({ batch, leftover, locked })`.

- [ ] **Step 1: Write the failing tests**

In `src/__tests__/batch-packing-form.behavior.test.tsx`:

1. Add `move: vi.fn(), undo: vi.fn(),` to `mocks`, and next to the other mocks:

```ts
vi.mock("@/server-functions/manufacturing/packaging/move-leftover-fn", () => ({ moveLeftoverFn: mocks.move, undoLeftoverMoveFn: mocks.undo }));
```

2. In `context()`, add at the top level:

```ts
    leftover: { out: [], in: [], targets: [{ id: "batch-2", batchId: "A0124", status: "completed" }] },
```

3. In `beforeEach`, add:

```ts
    mocks.move.mockResolvedValue({ success: true, moveId: "move-1", fromMixingRunId: "batch-1", toMixingRunId: "batch-2" });
    mocks.undo.mockResolvedValue({ success: true, fromMixingRunId: "batch-1", toMixingRunId: "batch-2" });
```

4. Add these tests:

```ts
  it("moves leftover to another batch with a reason", async () => {
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Move leftover to another batch" }));
    const save = screen.getByRole("button", { name: "Move leftover" }) as HTMLButtonElement;
    fireEvent.change(screen.getByLabelText("Move to batch"), { target: { value: "batch-2" } });
    count("Leftover to move (kg)", "500.001");
    expect(screen.getByText("Only 500 kg is left to pack.")).toBeTruthy();
    count("Leftover to move (kg)", "2");
    expect(save.disabled).toBe(true);
    count("Why is the leftover moving?", "No 2 kg pack size");
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    await waitFor(() => expect(mocks.move).toHaveBeenCalledWith({ data: { fromMixingRunId: "batch-1", toMixingRunId: "batch-2", quantity: "2", reason: "No 2 kg pack size" } }));
  });

  it("lists moves out with undo, and moves in", async () => {
    mocks.context.mockResolvedValue({
      ...context(),
      leftover: {
        targets: [],
        out: [
          { id: "move-2", toBatchId: "A0124", quantity: "2.000", reason: "No 2 kg pack size", by: "Ali", undoneBy: null, canUndo: true },
          { id: "move-1", toBatchId: "A0125", quantity: "1.500", reason: "Spare", by: "Ali", undoneBy: "Sara", canUndo: false },
        ],
        in: [{ id: "move-0", fromBatchId: "A0122", quantity: "3.000", reason: "No 3 kg pack", by: "Ali" }],
      },
    });
    mount();
    expect(await screen.findByText("Moved 2 kg to Batch A0124 by Ali: No 2 kg pack size")).toBeTruthy();
    expect(screen.getByText("Moved 1.5 kg to Batch A0125 by Ali: Spare (undone by Sara)")).toBeTruthy();
    expect(screen.getByText("Received 3 kg from Batch A0122 by Ali: No 3 kg pack")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Undo move to Batch A0125" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Undo move to Batch A0124" }));
    await waitFor(() => expect(mocks.undo).toHaveBeenCalledWith({ data: { moveId: "move-2" } }));
  });

  it("does not offer moving or undo to a read-only viewer", async () => {
    mocks.context.mockResolvedValue({
      ...context(),
      batch: { ...context().batch, canRecord: false },
      leftover: { targets: [], in: [], out: [{ id: "move-2", toBatchId: "A0124", quantity: "2.000", reason: "x", by: "Ali", undoneBy: null, canUndo: true }] },
    });
    mount();
    await screen.findByText("Viewing packing records");
    expect(screen.queryByRole("button", { name: "Move leftover to another batch" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Undo move to Batch A0124" })).toBeNull();
  });
```

- [ ] **Step 2: Run them to check they fail**

Run: `bun run test src/__tests__/batch-packing-form.behavior.test.tsx`
Expected: the three new tests FAIL.

- [ ] **Step 3: Context**

In `get-batch-packing-context-fn.ts`:
- Add `batchLeftoverMoves` to the production-schema import, `alias` from `drizzle-orm/pg-core`, and `ne`, `or` to the `drizzle-orm` import if not already there.
- Before `return {`, add:

```ts
    const toRun = alias(mixingRuns, "to_run");
    const fromRun = alias(mixingRuns, "from_run");
    const undoneBy = alias(user, "undone_by");
    const outRows = await tx.select({ id: batchLeftoverMoves.id, toId: batchLeftoverMoves.toMixingRunId, toBatchId: toRun.batchId, quantity: batchLeftoverMoves.quantity, reason: batchLeftoverMoves.reason, by: user.name, undoneBy: undoneBy.name, undoneAt: batchLeftoverMoves.undoneAt, receiverUsedAtMove: batchLeftoverMoves.receiverUsedAtMove })
      .from(batchLeftoverMoves).innerJoin(toRun, eq(toRun.id, batchLeftoverMoves.toMixingRunId)).innerJoin(user, eq(user.id, batchLeftoverMoves.actorId)).leftJoin(undoneBy, eq(undoneBy.id, batchLeftoverMoves.undoneById))
      .where(eq(batchLeftoverMoves.fromMixingRunId, run.id)).orderBy(desc(batchLeftoverMoves.createdAt));
    const leftoverOut = [];
    for (const row of outRows) {
      // Same rule as undo: the receiver has packed and moved nothing since the move.
      const canUndo = canRecord && !row.undoneAt && (await bulkUsed(tx, row.toId)).eq(row.receiverUsedAtMove);
      leftoverOut.push({ id: row.id, toBatchId: row.toBatchId, quantity: row.quantity, reason: row.reason, by: row.by, undoneBy: row.undoneBy, canUndo });
    }
    const leftoverIn = await tx.select({ id: batchLeftoverMoves.id, fromBatchId: fromRun.batchId, quantity: batchLeftoverMoves.quantity, reason: batchLeftoverMoves.reason, by: user.name })
      .from(batchLeftoverMoves).innerJoin(fromRun, eq(fromRun.id, batchLeftoverMoves.fromMixingRunId)).innerJoin(user, eq(user.id, batchLeftoverMoves.actorId))
      .where(and(eq(batchLeftoverMoves.toMixingRunId, run.id), isNull(batchLeftoverMoves.undoneAt))).orderBy(desc(batchLeftoverMoves.createdAt));
    const targets = canRecord ? await tx.select({ id: mixingRuns.id, batchId: mixingRuns.batchId, status: mixingRuns.status }).from(mixingRuns)
      .where(and(eq(mixingRuns.formulaId, run.formulaId), ne(mixingRuns.id, run.id), or(eq(mixingRuns.status, "in_progress"), eq(mixingRuns.status, "completed"))))
      .orderBy(desc(mixingRuns.createdAt)).limit(50) : [];
```

  (also add `isNull` to the `drizzle-orm` import). Add `leftover: { out: leftoverOut, in: leftoverIn, targets },` to the returned object.

  `canRecord` already means "this person may record packing on this completed batch", which is the same rule as moving and undoing.

- [ ] **Step 4: Hooks**

In `use-batch-packing.ts`, add `import { moveLeftoverFn, undoLeftoverMoveFn } from "@/server-functions/manufacturing/packaging/move-leftover-fn";` and:

```ts
// A move changes what both batches can pack, so both refresh.
export function useMoveLeftover() {
  const refresh = useRefreshBatchPacking();
  return useMutation({
    mutationFn: (input: Parameters<typeof moveLeftoverFn>[0]) => moveLeftoverFn(input),
    retry: false,
    onSuccess: (result) => Promise.all([refresh(result.fromMixingRunId), refresh(result.toMixingRunId)]),
  });
}

export function useUndoLeftoverMove() {
  const refresh = useRefreshBatchPacking();
  return useMutation({
    mutationFn: (input: Parameters<typeof undoLeftoverMoveFn>[0]) => undoLeftoverMoveFn(input),
    retry: false,
    onSuccess: (result) => Promise.all([refresh(result.fromMixingRunId), refresh(result.toMixingRunId)]),
  });
}
```

(The `(input) => fn(input)` wrapper matters: passing the server function directly makes TanStack Query call it with a second argument.)

- [ ] **Step 5: The component**

Create `src/components/packaging/leftover-moves.tsx`:

```tsx
import Big from "big.js";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { useMoveLeftover, useUndoLeftoverMove } from "@/hooks/manufacturing/packaging/use-batch-packing";

type Leftover = {
  out: { id: string; toBatchId: string; quantity: string; reason: string; by: string; undoneBy: string | null; canUndo: boolean }[];
  in: { id: string; fromBatchId: string; quantity: string; reason: string; by: string }[];
  targets: { id: string; batchId: string; status: string }[];
};
type Batch = { id: string; bulkUnit: string; availableBulk: string; canRecord: boolean };

const plain = (value: string) => new Big(value).toString();

// Leftover moved to and received from other batches of the same formula, with undo and the move form.
export function LeftoverMoves({ batch, leftover, locked }: { batch: Batch; leftover: Leftover; locked: boolean }) {
  const [open, setOpen] = useState(false);
  const undo = useUndoLeftoverMove();
  const unit = batch.bulkUnit;
  if (!batch.canRecord && !leftover.out.length && !leftover.in.length) return null;
  return (
    <div className="flex flex-col gap-2 rounded-xl border p-4">
      {leftover.out.map((move) => (
        <div key={move.id} className="flex flex-wrap items-center gap-2 text-sm">
          <span className={move.undoneBy ? "text-muted-foreground line-through" : ""}>
            {`Moved ${plain(move.quantity)} ${unit} to Batch ${move.toBatchId} by ${move.by}: ${move.reason}${move.undoneBy ? ` (undone by ${move.undoneBy})` : ""}`}
          </span>
          {batch.canRecord && move.canUndo && (
            <Button type="button" variant="link" size="sm" className="h-auto p-0" aria-label={`Undo move to Batch ${move.toBatchId}`} disabled={locked || undo.isPending}
              onClick={() => undo.mutate({ data: { moveId: move.id } }, { onSuccess: () => toast.success("Move undone.") })}>
              Undo
            </Button>
          )}
        </div>
      ))}
      {leftover.in.map((move) => (
        <p key={move.id} className="text-sm">{`Received ${plain(move.quantity)} ${unit} from Batch ${move.fromBatchId} by ${move.by}: ${move.reason}`}</p>
      ))}
      {undo.error && <p className="text-sm text-destructive">{undo.error.message}</p>}
      {batch.canRecord && !open && (
        <Button type="button" variant="outline" size="sm" className="self-start" disabled={locked || new Big(batch.availableBulk).lte(0)} onClick={() => setOpen(true)}>
          Move leftover to another batch
        </Button>
      )}
      {batch.canRecord && open && <MoveLeftoverForm batch={batch} targets={leftover.targets} onDone={() => setOpen(false)} />}
    </div>
  );
}

function MoveLeftoverForm({ batch, targets, onDone }: { batch: Batch; targets: Leftover["targets"]; onDone: () => void }) {
  const [to, setTo] = useState("");
  const [quantity, setQuantity] = useState("");
  const [reason, setReason] = useState("");
  const mutation = useMoveLeftover();
  const unit = batch.bulkUnit;
  let amount: Big | null = null;
  try { if (/^\d+(?:\.\d{1,3})?$/.test(quantity.trim())) amount = new Big(quantity.trim()); } catch { amount = null; }
  const tooMuch = !!amount && amount.gt(batch.availableBulk);
  const valid = to !== "" && !!amount && amount.gt(0) && !tooMuch && reason.trim() !== "";

  function save() {
    if (!valid || mutation.isPending) return;
    mutation.mutate(
      { data: { fromMixingRunId: batch.id, toMixingRunId: to, quantity: quantity.trim(), reason: reason.trim() } },
      { onSuccess: () => { toast.success("Leftover moved."); onDone(); } },
    );
  }

  return (
    <div className="flex flex-col gap-3 rounded-lg border bg-background p-3">
      {targets.length === 0 ? (
        <p className="text-sm text-muted-foreground">No other batch of this formula is mixing or complete.</p>
      ) : (
        <NativeSelect aria-label="Move to batch" value={to} onChange={(event) => setTo(event.target.value)}>
          <NativeSelectOption value="">Pick a batch</NativeSelectOption>
          {targets.map((target) => (
            <NativeSelectOption key={target.id} value={target.id}>{`Batch ${target.batchId} · ${target.status === "completed" ? "complete" : "mixing"}`}</NativeSelectOption>
          ))}
        </NativeSelect>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Input aria-label={`Leftover to move (${unit})`} inputMode="decimal" className="w-32" value={quantity} onChange={(event) => setQuantity(event.target.value)} />
        <span className="text-sm">{unit}</span>
        <span className="text-sm text-muted-foreground">{`${plain(batch.availableBulk)} ${unit} left to pack`}</span>
      </div>
      {tooMuch && <p className="text-sm text-destructive">{`Only ${plain(batch.availableBulk)} ${unit} is left to pack.`}</p>}
      <Input aria-label="Why is the leftover moving?" placeholder="Why is the leftover moving?" maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} />
      {mutation.error && <p className="text-sm text-destructive">{mutation.error.message}</p>}
      <div className="flex gap-2">
        <Button type="button" size="sm" disabled={!valid || mutation.isPending} onClick={save}>Move leftover</Button>
        <Button type="button" size="sm" variant="ghost" onClick={onDone}>Cancel</Button>
      </div>
    </div>
  );
}
```

- [ ] **Step 6: Wire it into the form**

In `batch-packing-form.tsx`:
- Add `import { LeftoverMoves } from "./leftover-moves";`.
- Right after the summary's closing `</dl>` (the one after "Formats available", ~line 488), add:

```tsx
      <LeftoverMoves batch={batch} leftover={data.leftover} locked={locked} />
```

- [ ] **Step 7: Run tests and typecheck**

Run: `bun run test src/__tests__/batch-packing-form.behavior.test.tsx src/__tests__/production-cost-visibility.test.ts`
Expected: PASS. If the cost visibility test fails because the fake query lacks `leftJoin`, add `query.leftJoin = () => query;` next to `innerJoin` in its fake (fakes only, never the assertions).
Run: `bun run typecheck`
Expected: no errors.

- [ ] **Step 8: Commit**

```bash
git add src/server-functions/manufacturing/packaging/get-batch-packing-context-fn.ts src/hooks/manufacturing/packaging/use-batch-packing.ts src/components/packaging/leftover-moves.tsx src/components/packaging/batch-packing-form.tsx src/__tests__/batch-packing-form.behavior.test.tsx src/__tests__/production-cost-visibility.test.ts
git commit -m "feat(packaging): move leftover to another batch from the packing screen"
```

---

### Task 5: Final checks (once, after all tasks)

- [ ] **Step 1:** `bun run test && bun run typecheck`. All pass except the 4 `manufacturing-screens.behavior.test.tsx` failures that also fail on `main`. Run the integration suites with `TEST_DATABASE_URL` if a test database is available.
- [ ] **Step 2:** `bun run build`. Expect success.
- [ ] **Step 3:** `graphify update .`
- [ ] **Step 4: One review and one browser walkthrough** (covers this plan and the earlier format-card / edit-produced plan on the same branch). Run `bun run dev`, open a completed batch, then Packing:
  - Format card: choose "Nice 20 Kg Pack". The bag's count taken box shows in the card with "Needed 0" before typing packs. No "Materials used" card. "Nice 5 Kg Pack" shows film rolls and their lot picker in the card.
  - Change batch produced from 460 to 505 with a reason. Available to pack rises by 45 kg and the change line shows.
  - Move 2 kg to another batch of the same formula. A's available drops by 2 kg and the "Moved" line shows with Undo. Open the other batch: available rises by 2 kg and the "Received" line shows. Undo from the first batch: both go back.
  - Move again, record a small packing on the receiving batch, and check that Undo is gone on the first batch.
  - Check the activity timeline: entries for the move and undo on both batches, and for the batch produced change.
  - Run the code-review skill once over the branch.
