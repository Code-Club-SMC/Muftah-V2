# Packing Materials in the Format Card and Editable Batch Produced Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Per the user's standing preference, do **not** run a review or browser walkthrough after each task. Do one review and one browser walkthrough after all tasks are done.

**Goal:**
1. Put every packaging material's input inside the pack format card, the way film rolls already are. Counted packaging (bottles, bags, cartons, stickers) gets its count taken box and lot picker there. Film gets its lot picker there too. The separate "Materials used" card is removed. The boxes show as soon as a format is chosen, before any pack count is typed.
2. Let the operator or a manager change "Batch produced" on the packing screen after mixing is complete, with a reason. Above target is allowed with no limit (500 kg target, 505 kg produced). The new amount may not be below what is already packed. The old value is kept for history. Saved packs keep their cost.

**Architecture:**
- Part 1 is UI only. A new `FormatMaterials` component renders each material of a format (film rolls or counted taken box, plus `LotPicker`) once, in the first format card that uses it. The form's lot-pick, validation and submission logic stay as they are: they still read the `needs` map, so a material whose need is 0 is shown but never sent.
- Part 2 adds a server core, `editBatchProducedCore`, and a history table, `mixing_output_corrections`. The core updates `actualBulkProduced`, `chemicalCostPerUnit`, `yieldPercentage` and the shortfall fields on the mixing run. Packing cost needs no change: `recordBatchPackingCore` already splits the batch's chemical cost cumulatively over the produced amount, so the next packing absorbs any difference and the total always equals the batch cost.

**Tech Stack:** TanStack Start server functions, Drizzle ORM + PostgreSQL, React + shadcn/ui, TanStack Query, big.js, zod, Vitest (+ Testing Library).

**Spec:** No separate spec file. The agreed rules below were settled with the user on 2026-12-08. Treat them as the spec.

## Agreed rules (the spec)

**Materials in the format card**
1. Each pack format card shows all its packaging: the pack (bottle, bag, pouch or film), the carton if the format uses cartons, and extra packaging such as stickers.
2. These show as soon as the format is chosen, at the top of the card, before the counts.
3. Film (measured in KG) shows the roll editor, as it does today. Counted packaging shows "Needed N" (0 until packs are typed), the count taken box, the loss line, the reason when there's loss, and the "fewer than needed" note.
4. The price-lot picker for each material sits under its input in the same card. It appears once the amount leaving stock is known.
5. A material shared by two formats in the same entry (e.g. the same carton) shows once, in the first card that uses it. Its "Needed" is the total for all formats.
6. The separate "Materials used" card is removed.
7. A material whose need is 0 when the entry is confirmed (e.g. the format uses cartons but only loose packs were packed) is not saved. Its card shows "Not used by these counts". This matches today's behaviour.

**Edit batch produced**
8. Allowed only after mixing is complete. Before that, output entries are edited on the mixing screen, as today.
9. Who: the batch's operator (with the record packing permission) or a manager. This is the same rule as recording packing.
10. A reason is required (free text, up to 500 characters).
11. No upper limit relative to target. 505 kg for a 500 kg target is fine. The database can only store yield up to 999.99%, so more than 9.99 × target is refused with a plain message.
12. The new amount must be at least what's already used by saved packing (packed + packing loss + reserved legacy jobs), and above 0.
13. Below target: a shortfall reason (mixing reasons list) is needed. If the batch already has one, it is kept. At or above target: shortfall becomes 0 and its reason is cleared.
14. The mixing run's cost per kg (`totalChemicalCost ÷ produced`), yield % and shortfall update. Saved packs are not recalculated. The next packing takes its share from the new amount.
15. Every change is saved in history: old amount, new amount, reason, who, when. The packing screen shows the latest changes under "Batch produced".

## Global Constraints

- Never hand-edit files under `src/db/migrations/`. Change the schema, then run `bun run db:generate`.
- Production has real data. Schema changes must be additive (a new table only).
- Use Podman, never Docker, for local Postgres (port 5433).
- Do not touch order booker self-service routes.
- Quantities: 3 decimals. Money: 2 decimals. Cost per unit: 4 decimals. Use big.js, never JS floats.
- UI copy: plain, short words.
- After all code changes, run `graphify update .`.
- Work on a branch: `feat/format-card-materials-and-edit-produced`.

## File Structure

| File | Change | Responsibility |
|---|---|---|
| `src/components/packaging/format-materials.tsx` | Create | All packaging inputs and lot pickers for one format card |
| `src/components/packaging/batch-packing-form.tsx` | Modify | Use `FormatMaterials` in each card. Remove the "Materials used" card. Add the batch produced editor |
| `src/__tests__/batch-packing-form.behavior.test.tsx` | Modify | Tests for materials in the card and editing batch produced |
| `src/db/schemas/production-schema.ts` | Modify | Add the `mixingOutputCorrections` table |
| `src/server-functions/manufacturing/mixing/edit-batch-produced-core.server.ts` | Create | Rules and writes for changing batch produced |
| `src/server-functions/manufacturing/mixing/edit-batch-produced-fn.ts` | Create | Server function wrapper |
| `src/__tests__/integration/edit-batch-produced.test.ts` | Create | DB tests for the core |
| `src/server-functions/manufacturing/packaging/get-batch-packing-context-fn.ts` | Modify | Return target, shortfall reason, recent corrections |
| `src/hooks/manufacturing/packaging/use-batch-packing.ts` | Modify | `useEditBatchProduced` mutation |
| `src/components/packaging/batch-produced-editor.tsx` | Create | The edit form under "Batch produced" |

---

### Task 1: All packaging inside the format card

**Files:**
- Create: `src/components/packaging/format-materials.tsx`
- Modify: `src/components/packaging/batch-packing-form.tsx` (the `filmMaterialsFor` helper ~line 288, the card children ~533-575, the "Materials used" card ~670-715)
- Test: `src/__tests__/batch-packing-form.behavior.test.tsx`

**Interfaces:**
- Consumes (all exist today): `MaterialUseRow`, `stockOutFor`, `emptyMaterialUse`, `type MaterialUseDraft` from `./material-use-row`; `FilmRollsEditor` from `./film-rolls-editor`; `LotPicker` from `@/components/inventory/lot-picker`; `type LotPick`, `type LotBalance` from `@/lib/inventory/material-lots`.
- Produces: `FormatMaterials(props: { items: FormatMaterialItem[]; disabled: boolean; lotsLoading: boolean; lotsError: string; onUse: (materialId: string, value: MaterialUseDraft) => void; onPicks: (materialId: string, picks: LotPick[]) => void })`, with
  `type FormatMaterialItem = { materialId: string; name: string; unit: string; measuredInKg: boolean; gramsPerShopper: string | null; needed: string; inUse: boolean; counted: boolean; use: MaterialUseDraft | undefined; stockOut: string; picks: LotPick[]; lots: LotBalance[] }`.

- [ ] **Step 1: Create the branch**

```bash
git checkout main && git pull && git checkout -b feat/format-card-materials-and-edit-produced
```

- [ ] **Step 2: Write the failing tests**

In `src/__tests__/batch-packing-form.behavior.test.tsx`:

Replace the existing test `"blocks review until the count taken is typed, and sends it"` with this version. The text "Enter the count taken to pick lots" stays, but now inside the card:

```ts
  it("shows the count taken box in the format card as soon as the format is chosen", async () => {
    mount();
    await add("300");
    const card = screen.getByRole("region", { name: "Packing format Rs.300" });
    expect(within(card).getByLabelText("Pouch taken (pcs)")).toBeTruthy();
    expect(within(card).getByText("Needed 0")).toBeTruthy();
    expect(screen.queryByText("Materials used")).toBeNull();
    fireEvent.change(within(card).getByLabelText("Pouch taken (pcs)"), { target: { value: "103" } });
    count("Rs.300: Loose packs", "100");
    expect(within(card).getByText("Needed 100")).toBeTruthy();
    expect(within(card).getByText("Loss 3 pcs")).toBeTruthy();
    const review = screen.getByRole("button", { name: "Review packing" }) as HTMLButtonElement;
    expect(review.disabled).toBe(true);
    fireEvent.change(within(card).getByLabelText("Reason for extra Pouch"), { target: { value: "torn" } });
    expect(review.disabled).toBe(false);
    fireEvent.click(review);
    fireEvent.click(screen.getByRole("button", { name: "Confirm & add to finished goods" }));
    await screen.findByText("Packing saved");
    expect(mocks.record.mock.calls[0][0].data.lotPicks).toEqual([
      { materialId: "pouch", picks: [{ lotId: "pouch-a", quantity: "103.000" }], taken: "103", reason: "torn" },
    ]);
  });

  it("shows a shared carton once, in the first card, with the total need", async () => {
    mount();
    await add("100");
    await add("200");
    count("Rs.100: Full cartons", "2");
    count("Rs.200: Full cartons", "3");
    const first = screen.getByRole("region", { name: "Packing format Rs.100" });
    const second = screen.getByRole("region", { name: "Packing format Rs.200" });
    expect(within(first).getByLabelText("Carton taken (pcs)")).toBeTruthy();
    expect(within(second).queryByLabelText("Carton taken (pcs)")).toBeNull();
    expect(within(first).getByText("Needed 5")).toBeTruthy();
  });

  it("says a carton is not used when only loose packs are counted, and does not send it", async () => {
    mount();
    await add("100");
    count("Rs.100: Loose packs", "40");
    const card = screen.getByRole("region", { name: "Packing format Rs.100" });
    expect(within(card).getByText("Not used by these counts")).toBeTruthy();
    takeAsNeeded();
    fireEvent.click(screen.getByRole("button", { name: "Review packing" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm & add to finished goods" }));
    await screen.findByText("Packing saved");
    expect(mocks.record.mock.calls[0][0].data.lotPicks.map((pick: { materialId: string }) => pick.materialId)).toEqual(["pouch"]);
  });
```

`takeAsNeeded()` fills each taken box with its `data-needed`, which is "0" for the unused carton. That is fine because the carton isn't sent.

- [ ] **Step 3: Run them to check they fail**

Run: `bun run test src/__tests__/batch-packing-form.behavior.test.tsx`
Expected: the three new tests FAIL (the taken box is not in the card, and the "Materials used" card still shows).

- [ ] **Step 4: Create `FormatMaterials`**

Create `src/components/packaging/format-materials.tsx`:

```tsx
import { LotPicker } from "@/components/inventory/lot-picker";
import { Skeleton } from "@/components/ui/skeleton";
import type { LotBalance, LotPick } from "@/lib/inventory/material-lots";
import { FilmRollsEditor } from "./film-rolls-editor";
import { MaterialUseRow, emptyMaterialUse, type MaterialUseDraft } from "./material-use-row";

export type FormatMaterialItem = {
  materialId: string; name: string; unit: string; measuredInKg: boolean; gramsPerShopper: string | null;
  needed: string; inUse: boolean; counted: boolean; use: MaterialUseDraft | undefined; stockOut: string; picks: LotPick[]; lots: LotBalance[];
};

type Props = {
  items: FormatMaterialItem[]; disabled: boolean; lotsLoading: boolean; lotsError: string;
  onUse: (materialId: string, value: MaterialUseDraft) => void; onPicks: (materialId: string, picks: LotPick[]) => void;
};

// Every packaging material of one format card: film rolls or the count taken, then the price lot it came from.
// Shown as soon as the format is chosen. A material with no need for these counts is shown but not saved.
export function FormatMaterials({ items, disabled, lotsLoading, lotsError, onUse, onPicks }: Props) {
  return (
    <div className="flex flex-col gap-3">
      {items.map((item) => (
        <div key={item.materialId} className="flex flex-col gap-3">
          {item.measuredInKg ? (
            <FilmRollsEditor name={item.name} rolls={item.use?.rolls ?? []} totalPacks={Number(item.needed)} gramsPerPack={item.gramsPerShopper}
              disabled={disabled} onChange={(rolls) => onUse(item.materialId, { ...(item.use ?? emptyMaterialUse()), rolls })} />
          ) : (
            <div className="rounded-lg border p-3">
              <MaterialUseRow name={item.name} unit={item.unit} measuredInKg={false} needed={item.needed} gramsPerShopper={item.gramsPerShopper}
                value={item.use} disabled={disabled} onChange={(value) => onUse(item.materialId, value)} />
            </div>
          )}
          {!item.inUse ? (
            item.counted ? <p className="text-sm text-muted-foreground">Not used by these counts</p> : null
          ) : lotsError ? (
            <p className="text-sm text-destructive">{lotsError}</p>
          ) : lotsLoading ? (
            <Skeleton className="h-16 w-full" />
          ) : item.stockOut === "" ? (
            <p className="text-sm text-muted-foreground">{item.measuredInKg ? "Add the roll weight to pick lots" : "Enter the count taken to pick lots"}</p>
          ) : (
            <LotPicker oldestFirst name={item.name} unit={item.unit} required={item.stockOut} lots={item.lots} value={item.picks}
              onChange={(picks) => onPicks(item.materialId, picks)} />
          )}
        </div>
      ))}
    </div>
  );
}
```

`counted` is true when the card's line has a valid pack count. It shows "Not used by these counts" for a material with no need.

- [ ] **Step 5: Use it in the form**

In `batch-packing-form.tsx`:

1. Add `import { FormatMaterials, type FormatMaterialItem } from "./format-materials";`. Remove the now unused `FilmRollsEditor` import, and the `LotPicker` import if nothing else uses it (check with grep).
2. Replace `filmMaterialsFor` with:

```ts
  // Every packaging material a format takes: its pack, its carton when it uses cartons, and extras.
  const materialsFor = (recipeId: string) => {
    const own = data.formatMaterials.find((item) => item.formatId === recipeId);
    const format = formats.find((item) => item.id === recipeId);
    const ids = [
      own?.containerPackagingId,
      format?.usesCartons ? own?.cartonPackagingId : null,
      ...data.extras.filter((extra) => extra.recipeId === recipeId).map((extra) => extra.packagingMaterialId),
    ];
    return [...new Set(ids)].filter((id): id is string => !!id && !!data.materials.find((item) => item.id === id));
  };
  const materialItem = (materialId: string, counted: boolean): FormatMaterialItem => {
    const material = data.materials.find((item) => item.id === materialId);
    const measuredInKg = !!material?.measuredInKg;
    const name = material?.name ?? "Packaging material";
    const neededAmount = needs.get(materialId)?.total.toString() ?? "0";
    const use = draft.materialUse[materialId];
    return {
      materialId, name, unit: packagingUnit(material), measuredInKg, gramsPerShopper: material?.weightPerPack ?? null,
      needed: neededAmount, inUse: needs.has(materialId), counted, use,
      stockOut: stockOutFor({ name, measuredInKg, needed: neededAmount, gramsPerShopper: material?.weightPerPack ?? null, value: use }),
      picks: draft.lotPicks[materialId] ?? [], lots: lots.data?.[materialId] ?? [],
    };
  };
```

3. In `draft.lines.map(...)`, replace the `films` computation and the `{films.map(...)}` children with:

```tsx
              // Each material shows once, in the first format card that uses it.
              const own = materialsFor(line.recipeId).filter(
                (materialId) => draft.lines.find((other) => materialsFor(other.recipeId).includes(materialId)) === line,
              );
              const counted = calculated.some((row) => row.line === line && !!row.result);
```

and as the `PackingFormatRow` children:

```tsx
                  {!draft.submitted && own.length > 0 && (
                    <FormatMaterials
                      items={own.map((materialId) => materialItem(materialId, counted))}
                      disabled={editingDisabled || review}
                      lotsLoading={needs.size > 0 && !lots.data}
                      lotsError={materialsError || lots.error?.message || ""}
                      onUse={setMaterialUse}
                      onPicks={setLotPicks}
                    />
                  )}
```

Check what `calculated` holds (it is built near the top of `BatchPackingEditor` from `draft.lines`). If its rows don't carry `line`, compare by `recipeId` instead: `row.recipeId === line.recipeId` or whatever key the row has. Do not change how `calculated` is built.

4. Delete the whole `{!review && !draft.submitted && (materialsError || needed.length > 0) && ( <Card> ... Materials used ... </Card> )}` block.

5. Keep the `needed` list, `lotsValid`, `setMaterialUse`, `setLotPicks` and `confirm()` unchanged. They still read `needs`, so materials with no need are never validated or sent.

- [ ] **Step 6: Run the tests**

Run: `bun run test src/__tests__/batch-packing-form.behavior.test.tsx src/__tests__/packing-material-use.behavior.test.tsx`
Expected: PASS. If an older test relied on the "Materials used" card's position (e.g. finding a lot input with `screen.getByLabelText`), it still works because labels are unique. Fix only selectors, never the behaviour being asserted.

Run: `bun run typecheck`
Expected: no errors.

- [ ] **Step 7: Commit**

```bash
git add src/components/packaging/format-materials.tsx src/components/packaging/batch-packing-form.tsx src/__tests__/batch-packing-form.behavior.test.tsx
git commit -m "feat(packaging): enter counts taken and lots inside the pack format card"
```

---

### Task 2: History table for batch produced changes

**Files:**
- Modify: `src/db/schemas/production-schema.ts` (add after the `mixingProgressLogs` table)
- Generated: `src/db/migrations/0040_*.sql` (or the next number), snapshot, journal

**Interfaces:**
- Produces: `mixingOutputCorrections` table export: `id, mixingRunId, previousQuantity, newQuantity, reason, actorId, createdAt`. It is exported from `@/db` through the existing `...productionSchema` spread.

- [ ] **Step 1: Add the table**

Find `export const mixingProgressLogs` in `production-schema.ts` and add after its definition:

```ts
// Each change to a completed batch's produced amount. The first value stays traceable.
export const mixingOutputCorrections = pgTable("mixing_output_corrections", {
  id: text("id").primaryKey().$defaultFn(() => createId()),
  mixingRunId: text("mixing_run_id").notNull().references(() => mixingRuns.id),
  previousQuantity: decimal("previous_quantity", { precision: 12, scale: 3 }).notNull(),
  newQuantity: decimal("new_quantity", { precision: 12, scale: 3 }).notNull(),
  reason: text("reason").notNull(),
  actorId: text("actor_id").notNull().references(() => user.id),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, t => ({ runIdx: index("mixing_output_corrections_run_idx").on(t.mixingRunId, t.createdAt) }));
```

- [ ] **Step 2: Generate and check the migration**

Run: `bun run db:generate`
Expected: one new SQL file with only `CREATE TABLE "mixing_output_corrections"`, two foreign keys and one index. If anything else appears, stop and report it. Do not edit it.

- [ ] **Step 3: Apply locally**

Run: `podman compose up -d && bun run db:migrate`
Expected: applies with no error.

- [ ] **Step 4: Commit**

```bash
git add src/db/schemas/production-schema.ts src/db/migrations
git commit -m "feat(db): keep a history of batch produced changes"
```

---

### Task 3: Server rules for changing batch produced

**Files:**
- Create: `src/server-functions/manufacturing/mixing/edit-batch-produced-core.server.ts`
- Create: `src/server-functions/manufacturing/mixing/edit-batch-produced-fn.ts`
- Test: `src/__tests__/integration/edit-batch-produced.test.ts`

**Interfaces:**
- Consumes: `authorizePacking`, `packingAvailability` from `@/server-functions/manufacturing/packaging/batch-packing-core.server`; `MIXING_REASONS`, `checkReason`, `reasonCodes` from `@/lib/production/material-use`; `mixingOutputCorrections` (Task 2); `logActivityQuiet` from `@/lib/activity-logger.server`.
- Produces:
  - `editBatchProducedSchema` (zod): `{ mixingRunId: string; produced: string; reason: string; shortfallReason?: MIXING_REASONS code; shortfallNote?: string }`
  - `editBatchProducedCore(tx, input, actor: { id: string; name: string; permissions: readonly string[] | Set<string> }): Promise<{ success: true; mixingRunId: string; produced: string }>`
  - `editBatchProducedFn` (POST server function, same input)

- [ ] **Step 1: Write the failing integration tests**

Create `src/__tests__/integration/edit-batch-produced.test.ts`:

```ts
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { mixingOutputCorrections, mixingRuns } from "@/db/schemas/production-schema";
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
});
```

- [ ] **Step 2: Run them to check they fail**

Run: `TEST_DATABASE_URL=$TEST_URL DATABASE_URL=$TEST_URL bun run test src/__tests__/integration/edit-batch-produced.test.ts`
Expected: FAIL, cannot resolve the core module. With no test DB the suite skips. Say so in the task report.

- [ ] **Step 3: Write the core**

Create `src/server-functions/manufacturing/mixing/edit-batch-produced-core.server.ts`:

```ts
import Big from "big.js";
import { eq } from "drizzle-orm";
import { z } from "zod";
import type { db } from "@/db";
import { mixingOutputCorrections, mixingRuns } from "@/db/schemas/production-schema";
import { logActivityQuiet } from "@/lib/activity-logger.server";
import { MIXING_REASONS, checkReason, reasonCodes } from "@/lib/production/material-use";
import { authorizePacking, packingAvailability, type PackingActor } from "@/server-functions/manufacturing/packaging/batch-packing-core.server";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export const editBatchProducedSchema = z.object({
  mixingRunId: z.string().min(1),
  produced: z.string().trim().regex(/^\d+(?:\.\d{1,3})?$/, "Use a number with up to 3 decimals"),
  reason: z.string().trim().max(500),
  shortfallReason: z.enum(reasonCodes(MIXING_REASONS)).optional(),
  shortfallNote: z.string().trim().max(500).optional(),
});
export type EditBatchProducedInput = z.infer<typeof editBatchProducedSchema>;

// Changes a completed batch's produced amount. Above target has no limit.
// It can't go below what saved packing already used. Saved packs keep their cost:
// packing splits the batch cost over the produced amount cumulatively, so the next packing absorbs the change.
export async function editBatchProducedCore(tx: Tx, input: EditBatchProducedInput, actor: PackingActor & { name: string }) {
  const data = editBatchProducedSchema.parse(input);
  if (!data.reason) throw new Error("Enter why the amount is changing");
  const [run] = await tx.select().from(mixingRuns).where(eq(mixingRuns.id, data.mixingRunId)).for("update");
  if (!run) throw new Error("Mixing batch not found");
  authorizePacking(actor, run.operatorId);
  if (run.status !== "completed") throw new Error("Batch produced can be changed here only after mixing is complete");
  const produced = new Big(data.produced);
  if (produced.lte(0)) throw new Error("Batch produced must be more than 0");
  const previous = new Big(run.actualBulkProduced ?? 0);
  if (produced.eq(previous)) throw new Error("Enter a different amount");
  const used = previous.minus(await packingAvailability(tx, run));
  if (produced.lt(used)) throw new Error(`${used.toString()} ${run.bulkUnit} is already packed. Batch produced can't be less than that.`);
  const target = new Big(run.targetBulkQuantity);
  const yieldPercentage = produced.div(target).times(100).round(2, Big.roundHalfUp);
  if (yieldPercentage.gt("999.99")) throw new Error("Batch produced is more than 9.99 times the target. Check the amount.");
  const shortfall = produced.gte(target) ? new Big(0) : target.minus(produced);
  let shortfallReasonCode: string | null = null;
  let shortfallReason: string | null = null;
  if (shortfall.gt(0)) {
    if (data.shortfallReason || !run.shortfallReasonCode) {
      const error = checkReason(MIXING_REASONS, data.shortfallReason, data.shortfallNote, "a batch below target");
      if (error) throw new Error(error);
      shortfallReasonCode = data.shortfallReason!;
      shortfallReason = data.shortfallNote || null;
    } else {
      shortfallReasonCode = run.shortfallReasonCode;
      shortfallReason = run.shortfallReason;
    }
  }
  await tx.update(mixingRuns).set({
    actualBulkProduced: produced.toFixed(3),
    yieldPercentage: yieldPercentage.toFixed(2),
    shortfallQuantity: shortfall.toFixed(3),
    shortfallReasonCode,
    shortfallReason,
    chemicalCostPerUnit: new Big(run.totalChemicalCost ?? 0).div(produced).toFixed(4),
  }).where(eq(mixingRuns.id, run.id));
  await tx.insert(mixingOutputCorrections).values({ mixingRunId: run.id, previousQuantity: previous.toFixed(3), newQuantity: produced.toFixed(3), reason: data.reason, actorId: actor.id });
  logActivityQuiet({
    module: "manufacturing", action: "updated", entityType: "mixing_run", entityLabel: run.batchId,
    actorId: actor.id, actorName: actor.name,
    description: `Changed batch produced from ${previous.toFixed(3)} to ${produced.toFixed(3)} ${run.bulkUnit} for mixing batch ${run.batchId}: ${data.reason}`,
  });
  return { success: true as const, mixingRunId: run.id, produced: produced.toFixed(3) };
}
```

Note: `checkReason` builds "Pick a reason for a batch below target", which matches the test.

- [ ] **Step 4: The server function**

Create `src/server-functions/manufacturing/mixing/edit-batch-produced-fn.ts`:

```ts
import { createServerFn } from "@tanstack/react-start";
import { db } from "@/db";
import { requireAuthMiddleware } from "@/lib/middlewares";
import { editBatchProducedCore, editBatchProducedSchema } from "./edit-batch-produced-core.server";

export const editBatchProducedFn = createServerFn({ method: "POST" })
  .middleware([requireAuthMiddleware])
  .inputValidator(editBatchProducedSchema)
  .handler(({ data, context }) => db.transaction(tx => editBatchProducedCore(tx, data, {
    id: context.session.user.id, name: context.session.user.name, permissions: context.authContext.permissions,
  })));
```

- [ ] **Step 5: Run the tests**

Run: `TEST_DATABASE_URL=$TEST_URL DATABASE_URL=$TEST_URL bun run test src/__tests__/integration/edit-batch-produced.test.ts src/__tests__/integration/batch-packing.test.ts`
Expected: PASS (or skipped with no test DB; then state it).
Run: `bun run typecheck`
Expected: no errors.

- [ ] **Step 6: Commit**

```bash
git add src/server-functions/manufacturing/mixing/edit-batch-produced-core.server.ts src/server-functions/manufacturing/mixing/edit-batch-produced-fn.ts src/__tests__/integration/edit-batch-produced.test.ts
git commit -m "feat(production): change a completed batch's produced amount with a reason"
```

---

### Task 4: Edit batch produced on the packing screen

**Files:**
- Modify: `src/server-functions/manufacturing/packaging/get-batch-packing-context-fn.ts`
- Modify: `src/hooks/manufacturing/packaging/use-batch-packing.ts`
- Create: `src/components/packaging/batch-produced-editor.tsx`
- Modify: `src/components/packaging/batch-packing-form.tsx` (the summary `<dl>`, ~line 438)
- Test: `src/__tests__/batch-packing-form.behavior.test.tsx`

**Interfaces:**
- Consumes: `editBatchProducedFn` (Task 3), `mixingOutputCorrections` (Task 2), `MIXING_REASONS` from `@/lib/production/material-use`.
- Produces:
  - context `batch` gains `targetBulk: string`, `packedBulk: string` (produced − available) and `hasShortfallReason: boolean`. The context also gains `producedChanges: { previous: string; next: string; reason: string; by: string; at: Date }[]` (latest 5, newest first).
  - `useEditBatchProduced()`: a TanStack mutation. On success it calls `useRefreshBatchPacking()(mixingRunId)`.
  - `BatchProducedEditor({ batch, onDone })`.

- [ ] **Step 1: Write the failing tests**

In `src/__tests__/batch-packing-form.behavior.test.tsx`:

1. Add `edit: vi.fn()` to `mocks`, and this mock next to the others:

```ts
vi.mock("@/server-functions/manufacturing/mixing/edit-batch-produced-fn", () => ({ editBatchProducedFn: mocks.edit }));
```

2. In `context()`, add to `batch`: `targetBulk: "500.000", packedBulk: "0.000", hasShortfallReason: false`. Add `producedChanges: []` at the top level.
3. In `beforeEach`, add `mocks.edit.mockResolvedValue({ success: true, mixingRunId: "batch-1", produced: "505.000" });`.
4. Add these tests:

```ts
  it("changes batch produced above target with a reason", async () => {
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Change batch produced" }));
    count("New batch produced (kg)", "505");
    const save = screen.getByRole("button", { name: "Save batch produced" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    count("Why is it changing?", "Re-weighed the hopper");
    expect(screen.queryByLabelText("Reason for below target")).toBeNull();
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    await waitFor(() => expect(mocks.edit).toHaveBeenCalledWith({ data: { mixingRunId: "batch-1", produced: "505", reason: "Re-weighed the hopper" } }));
  });

  it("asks a below-target reason and blocks less than already packed", async () => {
    mocks.context.mockResolvedValue({ ...context(), batch: { ...context().batch, packedBulk: "200.000", availableBulk: "300.000" } });
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Change batch produced" }));
    count("New batch produced (kg)", "150");
    expect(screen.getByText("200 kg is already packed. Enter 200 kg or more.")).toBeTruthy();
    count("New batch produced (kg)", "460");
    expect(screen.getByLabelText("Reason for below target")).toBeTruthy();
  });

  it("shows the last change under batch produced", async () => {
    mocks.context.mockResolvedValue({ ...context(), producedChanges: [{ previous: "460.000", next: "505.000", reason: "Re-weighed", by: "Ali", at: "2026-12-08T06:00:00Z" }] });
    mount();
    expect(await screen.findByText("Changed from 460 kg to 505 kg by Ali: Re-weighed")).toBeTruthy();
  });

  it("does not offer the change to a read-only viewer", async () => {
    mocks.context.mockResolvedValue({ ...context(), batch: { ...context().batch, canRecord: false } });
    mount();
    await screen.findByText("Viewing packing records");
    expect(screen.queryByRole("button", { name: "Change batch produced" })).toBeNull();
  });
```

- [ ] **Step 2: Run them to check they fail**

Run: `bun run test src/__tests__/batch-packing-form.behavior.test.tsx`
Expected: the four new tests FAIL.

- [ ] **Step 3: Context**

In `get-batch-packing-context-fn.ts`:
- Add `mixingOutputCorrections` to the production-schema import, and `user` from `@/db/schemas/auth-schema`. `desc` is already imported.
- Before `return {`, add:

```ts
    const available = await packingAvailability(tx, run);
    const changes = await tx.select({ previous: mixingOutputCorrections.previousQuantity, next: mixingOutputCorrections.newQuantity, reason: mixingOutputCorrections.reason, by: user.name, at: mixingOutputCorrections.createdAt })
      .from(mixingOutputCorrections).innerJoin(user, eq(user.id, mixingOutputCorrections.actorId))
      .where(eq(mixingOutputCorrections.mixingRunId, run.id)).orderBy(desc(mixingOutputCorrections.createdAt)).limit(5);
```

- In `batch: {...}`, replace `availableBulk: (await packingAvailability(tx, run)).toFixed(3)` with `availableBulk: available.toFixed(3)`, and add:

```ts
        targetBulk: run.targetBulkQuantity,
        packedBulk: new Big(run.actualBulkProduced ?? 0).minus(available).toFixed(3),
        hasShortfallReason: !!run.shortfallReasonCode,
```

  (add `import Big from "big.js";`).
- Add `producedChanges: changes,` to the returned object.

- [ ] **Step 4: Hook**

In `use-batch-packing.ts`, add `import { editBatchProducedFn } from "@/server-functions/manufacturing/mixing/edit-batch-produced-fn";` and:

```ts
export function useEditBatchProduced() {
  const refresh = useRefreshBatchPacking();
  return useMutation({
    mutationFn: editBatchProducedFn,
    retry: false,
    onSuccess: (result) => refresh(result.mixingRunId),
  });
}
```

- [ ] **Step 5: The editor**

Create `src/components/packaging/batch-produced-editor.tsx`:

```tsx
import Big from "big.js";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { useEditBatchProduced } from "@/hooks/manufacturing/packaging/use-batch-packing";
import { MIXING_REASONS } from "@/lib/production/material-use";

type Batch = { id: string; bulkUnit: string; producedBulk: string; targetBulk: string; packedBulk: string; hasShortfallReason: boolean };

const plain = (value: string) => new Big(value).toString();

// Change a completed batch's produced amount. Above target has no limit.
// Not below what is already packed. A reason is always needed.
export function BatchProducedEditor({ batch, onDone }: { batch: Batch; onDone: () => void }) {
  const [produced, setProduced] = useState("");
  const [reason, setReason] = useState("");
  const [shortfallReason, setShortfallReason] = useState("");
  const [shortfallNote, setShortfallNote] = useState("");
  const mutation = useEditBatchProduced();
  const unit = batch.bulkUnit;
  let amount: Big | null = null;
  try { if (/^\d+(?:\.\d{1,3})?$/.test(produced.trim())) amount = new Big(produced.trim()); } catch { amount = null; }
  const belowPacked = !!amount && amount.lt(batch.packedBulk);
  const belowTarget = !!amount && amount.lt(batch.targetBulk);
  const needsShortfall = belowTarget && !batch.hasShortfallReason;
  const valid = !!amount && amount.gt(0) && !amount.eq(batch.producedBulk) && !belowPacked && reason.trim() !== "" &&
    (!needsShortfall || (shortfallReason !== "" && (shortfallReason !== "other" || shortfallNote.trim() !== "")));

  function save() {
    if (!valid || mutation.isPending) return;
    mutation.mutate(
      { data: { mixingRunId: batch.id, produced: produced.trim(), reason: reason.trim(),
        ...(belowTarget && shortfallReason ? { shortfallReason: shortfallReason as (typeof MIXING_REASONS)[number]["code"], ...(shortfallNote.trim() ? { shortfallNote: shortfallNote.trim() } : {}) } : {}) } },
      { onSuccess: () => { toast.success("Batch produced updated."); onDone(); } },
    );
  }

  return (
    <div className="flex flex-col gap-3 rounded-lg border bg-background p-3">
      <div className="flex flex-wrap items-center gap-2">
        <Input aria-label={`New batch produced (${unit})`} inputMode="decimal" className="w-32" placeholder={plain(batch.producedBulk)}
          value={produced} onChange={(event) => setProduced(event.target.value)} />
        <span className="text-sm">{unit}</span>
        <span className="text-sm text-muted-foreground">{`Target ${plain(batch.targetBulk)} ${unit}`}</span>
      </div>
      {belowPacked && <p className="text-sm text-destructive">{`${plain(batch.packedBulk)} ${unit} is already packed. Enter ${plain(batch.packedBulk)} ${unit} or more.`}</p>}
      <Input aria-label="Why is it changing?" placeholder="Why is it changing?" maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} />
      {needsShortfall && (
        <div className="flex flex-wrap gap-2">
          <NativeSelect aria-label="Reason for below target" value={shortfallReason} onChange={(event) => setShortfallReason(event.target.value)}>
            <NativeSelectOption value="">Pick a reason for below target</NativeSelectOption>
            {MIXING_REASONS.map((item) => <NativeSelectOption key={item.code} value={item.code}>{item.label}</NativeSelectOption>)}
          </NativeSelect>
          <Input aria-label="Note for below target" placeholder={shortfallReason === "other" ? "Note (required)" : "Note (optional)"} maxLength={500}
            className="flex-1" value={shortfallNote} onChange={(event) => setShortfallNote(event.target.value)} />
        </div>
      )}
      {mutation.error && <p className="text-sm text-destructive">{mutation.error.message}</p>}
      <div className="flex gap-2">
        <Button type="button" size="sm" disabled={!valid || mutation.isPending} onClick={save}>Save batch produced</Button>
        <Button type="button" size="sm" variant="ghost" onClick={onDone}>Cancel</Button>
      </div>
    </div>
  );
}
```

- [ ] **Step 6: Wire it into the summary**

In `batch-packing-form.tsx`:
- Import `BatchProducedEditor` from `./batch-produced-editor`.
- Add state in `BatchPackingEditor`, next to the other `useState` calls: `const [editingProduced, setEditingProduced] = useState(false);`.
- Replace the "Batch produced" `<div>` in the summary `<dl>` with:

```tsx
        <div className="col-span-2 sm:col-span-1">
          <dt className="text-sm text-muted-foreground">Batch produced</dt>
          <dd className="mt-1 flex flex-col gap-2">
            <span className="text-xl font-semibold tabular-nums">{amount(batch.producedBulk)}</span>
            {data.producedChanges[0] && (
              <span className="text-xs text-muted-foreground">
                {`Changed from ${amount(data.producedChanges[0].previous)} to ${amount(data.producedChanges[0].next)} by ${data.producedChanges[0].by}: ${data.producedChanges[0].reason}`}
              </span>
            )}
            {batch.canRecord && !editingProduced && (
              <Button type="button" variant="link" size="sm" className="h-auto self-start p-0" disabled={locked} onClick={() => setEditingProduced(true)}>
                Change batch produced
              </Button>
            )}
            {batch.canRecord && editingProduced && <BatchProducedEditor batch={batch} onDone={() => setEditingProduced(false)} />}
          </dd>
        </div>
```

If `data` is not in scope at that point, use the same variable the component already uses for `receipts` and `formats` (the packing context prop). If `locked` is defined after this JSX's position in the function, move nothing. Use `mutation.isPending || !!draft.submitted` inline instead.

- [ ] **Step 7: Run tests and typecheck**

Run: `bun run test src/__tests__/batch-packing-form.behavior.test.tsx`
Expected: PASS.
Run: `bun run typecheck`
Expected: no errors.

- [ ] **Step 8: Commit**

```bash
git add src/server-functions/manufacturing/packaging/get-batch-packing-context-fn.ts src/hooks/manufacturing/packaging/use-batch-packing.ts src/components/packaging/batch-produced-editor.tsx src/components/packaging/batch-packing-form.tsx src/__tests__/batch-packing-form.behavior.test.tsx
git commit -m "feat(packaging): change batch produced from the packing screen"
```

---

### Task 5: Final checks (once, after all tasks)

- [ ] **Step 1:** `bun run test && bun run typecheck`. All pass. Integration suites skip without `TEST_DATABASE_URL`; run them with it if a test DB is available.
- [ ] **Step 2:** `bun run build`. Expect success.
- [ ] **Step 3:** `graphify update .`
- [ ] **Step 4: One review and one browser walkthrough.** Run `bun run dev` and open a completed batch, then Packing:
  - Choose "Nice 20 Kg Pack". Before typing packs, the bag's count taken box shows in the card with "Needed 0". Type 23 loose packs. Needed becomes 23. Type taken 24, and loss 1 plus a reason should show. No "Materials used" card.
  - Choose "Nice 5 Kg Pack". The film rolls and their lot picker show in the card.
  - Change batch produced from 460 to 505 with a reason. Available to pack rises by 45 kg, and the change line shows. Try 100 after packing 200 kg: blocked.
  - Run the code-review skill once over the branch.
