# Film Rolls Carry Over Between Batches Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Per the user's standing preference, do **not** run a review or browser walkthrough after each task. Do one review and one browser walkthrough after all tasks are done.

**Goal:** A film roll that isn't finished in one packing stays on the machine and carries into the next packing of that film, whatever the batch. There is one open roll per film per factory floor. The roll's loss is worked out only when it is finished, and it is charged to the packs in that packing. Managers see a read-only list of open rolls.

**Architecture:**
- A new table, `film_rolls`, holds every physical roll: weight, kg left, its price lot, total cost, cost already charged, and open or finished. A partial unique index allows at most one open roll per (factory floor, film).
- **Stock** leaves once, when a roll is put on: the whole roll weight, taken from the oldest lot that holds the whole roll. The film on the machine is no longer on the shelf.
- **Cost** is charged per packing: film used × the roll's cost per kg. When a roll is finished, that packing gets the roll's whole remaining cost, so the roll's total cost is charged exactly once, to the cent. The loss cost is that remainder minus the cost of the film actually used.
- `filmRollUse` (pure) learns about a carried first roll. `recordBatchPackingCore` locks the open roll, checks the client continued the right one, takes stock for new rolls, charges cost, updates the open roll and inserts new ones. Film no longer uses the lot picker.
- `packing_film_rolls` (per-packing roll lines) gains a `film_roll_id` link.

**Tech Stack:** TanStack Start server functions, Drizzle ORM + PostgreSQL, React + shadcn/ui, TanStack Query, big.js, zod, Vitest (+ fast-check, Testing Library).

**Spec:** No separate spec file. The agreed rules below were settled with the user on 2026-12-09. They replace rule 1 ("rolls are never carried") and rule 8 (stock per packing) of `2026-12-07-packing-film-rolls-and-taken-counts.md`. Treat them as the spec.

## Agreed rules (the spec)

Example used throughout: 5 g of film per pack.

1. There is one packing machine. It runs one roll at a time.
2. There is **one open roll per film** (per factory floor). Switching product means the other film's roll comes off and waits, then continues when that film is packed again.
3. When a packing uses a film that has an open roll, that roll is **Roll 1** and is continued. It shows "on the machine · 25 kg left · since A0006". Its kg left is **not editable**: the operator can't correct it.
4. When a film has no open roll, the operator puts on a new roll and types its weight, as today.
5. If a packing ends with its last roll not finished, that roll stays open with kg left = weight − film used. There is no loss.
6. When a roll is finished (Finish roll), loss = kg left − film used in this packing. The loss is charged to **the packs in this packing** only. Earlier batches that used the roll are not touched (no recalculation).
7. **Stock:** a new roll leaves stock whole when it is put on, from the oldest lot that holds the whole roll. If no single lot holds it, the packing is refused with a plain message. Over a roll's life, its full weight leaves stock exactly once.
8. **Cost:** each packing pays film used × the roll's cost per kg. The packing that finishes the roll pays the roll's whole remaining cost, so a roll's total cost is charged exactly once.
9. **Open rolls list (read-only):** film, factory floor, kg left of weight, the batch that put it on, and when. It's shown on the Packing records page for people who can see manufacturing. Nobody can edit or remove rolls there.
10. Film no longer shows a price-lot picker in the format card. It shows which lot a new roll will come from.
11. The loss report keeps working: film loss is still written to the existing shopper columns.

**Changeover note (tell the user, no code):** rolls left unfinished before this release were never taken out of stock beyond the film used. After release, the operator puts such a roll on as a **new roll** and types its current weight. That takes the leftover out of stock once, which is correct.

## Global Constraints

- Never hand-edit files under `src/db/migrations/`. Change the schema, then run `bun run db:generate`.
- Production has real data. Schema changes must be additive (a new table, a new nullable column).
- Use Podman, never Docker, for local Postgres (port 5433).
- Do not touch order booker self-service routes.
- Quantities: 3 decimals. Money: 2 decimals. Cost per kg: 4 decimals. Use big.js only.
- UI copy: plain, short words.
- After all code changes, run `graphify update .`.
- Work on branch `feat/film-rolls-carry-over`.

## File Structure

| File | Change | Responsibility |
|---|---|---|
| `src/lib/production/film-rolls.ts` | Modify | Carried first roll. New-stock vs charged KG |
| `src/lib/production/film-rolls.test.ts` | Modify | Tests for carried rolls |
| `src/db/schemas/production-schema.ts` | Modify | `filmRolls` table. `packingFilmRolls.filmRollId` |
| `src/db/migrations/*` | Generated | Only via `bun run db:generate` |
| `src/lib/production/film-roll-lot.ts` | Create | Pure: pick the oldest lot that holds a whole roll |
| `src/lib/production/film-roll-lot.test.ts` | Create | Tests for that |
| `src/server-functions/manufacturing/packaging/batch-packing-core.server.ts` | Modify | Open-roll lock, stock on put-on, cost charging, roll writes |
| `src/__tests__/integration/packing-actual-use.test.ts` | Modify | Carry-over DB tests |
| `src/__tests__/integration/actual-use-flow.test.ts` | Modify | Film pick shape |
| `src/server-functions/manufacturing/packaging/get-batch-packing-context-fn.ts` | Modify | Return open rolls for the floor |
| `src/server-functions/manufacturing/packaging/get-open-film-rolls-fn.ts` | Create | Read-only list for managers |
| `src/components/packaging/packing-draft.ts` | Modify | `carriedRollId` on roll drafts |
| `src/components/packaging/film-rolls-editor.tsx` | Modify | Carried Roll 1 display. Lot note for new rolls |
| `src/components/packaging/format-materials.tsx` | Modify | No lot picker for film |
| `src/components/packaging/material-use-row.tsx` | Modify | `filmFor` uses the open roll |
| `src/components/packaging/batch-packing-form.tsx` | Modify | Pass open rolls. Film skips lot-pick validation, sends no picks |
| `src/components/packaging/open-film-rolls.tsx` | Create | Read-only open rolls card |
| `src/routes/_protected/manufacturing/packaging/index.tsx` | Modify | Show the card |
| `src/__tests__/packing-material-use.behavior.test.tsx`, `src/__tests__/batch-packing-form.behavior.test.tsx` | Modify | UI tests |
| `src/__tests__/open-film-rolls.behavior.test.tsx` | Create | List test |

---

### Task 1: Roll arithmetic knows a carried roll

**Files:** Modify `src/lib/production/film-rolls.ts`. Test `src/lib/production/film-rolls.test.ts`.

**Interfaces:**
- `filmRollInputSchema` gains `carriedRollId: z.string().min(1).optional()`. Only roll 1 may carry it.
- `filmRollUse(input)` keeps its signature. For a carried roll, `weightKg` is the kg left on it (the server passes the DB value; the client passes the context value).
- Each result roll gains `carried: boolean`, `newStockKg: string` (weight if new, `"0.000"` if carried) and `chargedKg: string` (film used + loss). The result totals gain `newStockKg` and `chargedKg`. `takenKg` is **removed**: grep for it and replace every use with `chargedKg` (the charge) or `newStockKg` (the stock), as the call site means.

- [ ] **Step 1: Branch**

```bash
git checkout main && git pull && git checkout -b feat/film-rolls-carry-over
```

- [ ] **Step 2: Failing tests.** In `film-rolls.test.ts`, rename every `takenKg` expectation to `chargedKg` (values unchanged: for new rolls, charged = used + loss). Then add:

```ts
  it("a carried roll takes no new stock and charges only what this packing used", () => {
    const result = filmRollUse({ ...base, totalPacks: 1000, rolls: [{ weightKg: "25", finished: false, carriedRollId: "r1" }] });
    expect(result.rolls[0]).toMatchObject({ carried: true, newStockKg: "0.000", chargedKg: "5.000", leftKg: "20.000", lossKg: "0.000" });
    expect([result.newStockKg, result.chargedKg]).toEqual(["0.000", "5.000"]);
  });

  it("finishing a carried roll puts its leftover as loss on this packing, then a new roll takes stock whole", () => {
    const result = filmRollUse({ ...base, totalPacks: 5000, rolls: [
      { weightKg: "25", finished: true, packs: 4800, carriedRollId: "r1" },
      { weightKg: "20", finished: false },
    ] });
    expect(result.rolls.map((roll) => [roll.packs, roll.filmUsedKg, roll.lossKg, roll.newStockKg, roll.chargedKg, roll.leftKg])).toEqual([
      [4800, "24.000", "1.000", "0.000", "25.000", "0.000"],
      [200, "1.000", "0.000", "20.000", "1.000", "19.000"],
    ]);
    expect([result.newStockKg, result.chargedKg, result.lossKg]).toEqual(["20.000", "26.000", "1.000"]);
  });

  it("only the first roll can be carried", () => {
    expect(() => filmRollUse({ ...base, totalPacks: 10, rolls: [{ weightKg: "1", finished: true, packs: 5 }, { weightKg: "1", finished: false, carriedRollId: "r1" }] }))
      .toThrow("Film roll 2: only the roll already on the machine can be continued");
  });
```

In the property test, replace `takenKg` with `chargedKg`.

- [ ] **Step 3: Run.** `bun run test src/lib/production/film-rolls.test.ts`. Expect FAIL.

- [ ] **Step 4: Implement.** In `film-rolls.ts`:
  - Add `carriedRollId: z.string().min(1).optional(),` to `filmRollInputSchema`.
  - Inside the `map`, after computing `label`, add:

```ts
    const carried = !!roll.carriedRollId;
    if (carried && index > 0) throw new Error(`${label}: only the roll already on the machine can be continued`);
```

  - Replace the returned object with:

```ts
    const loss = roll.finished ? weight.minus(filmUsed) : new Big(0);
    return {
      position: index + 1, carried, weightKg: kg(weight), finished: roll.finished, packs, filmUsedKg: kg(filmUsed),
      lossKg: kg(loss), chargedKg: kg(filmUsed.plus(loss)), newStockKg: kg(carried ? new Big(0) : weight),
      leftKg: kg(roll.finished ? new Big(0) : weight.minus(filmUsed)),
    };
```

  - Change `sum`'s key type to `"filmUsedKg" | "lossKg" | "chargedKg" | "newStockKg"`. Return `chargedKg: sum("chargedKg"), newStockKg: sum("newStockKg")` instead of `takenKg`.
  - Update the comment above `filmRollUse`: "A roll already on the machine (carried) takes no new stock. A new roll leaves stock whole. Each packing is charged the film it used, plus the leftover of any roll it finishes."
  - Run `grep -rn "takenKg" src`. In `material-use-row.tsx`, `stockOutFor`'s film branch now returns `new Big(filmFor(input).newStockKg).toString()`. `film-rolls-editor.tsx` is rewritten in Task 5. Leave the core to Task 3. Typecheck may fail until then.

- [ ] **Step 5: Run.** `bun run test src/lib/production/film-rolls.test.ts`. Expect PASS.

- [ ] **Step 6: Commit.**

```bash
git add src/lib/production/film-rolls.ts src/lib/production/film-rolls.test.ts src/components/packaging/material-use-row.tsx
git commit -m "feat(production): roll arithmetic continues the roll already on the machine"
```

---

### Task 2: Roll table and the whole-roll lot rule

**Files:** Modify `src/db/schemas/production-schema.ts`. Create `src/lib/production/film-roll-lot.ts` and its test.

**Interfaces:**
- `filmRolls` table: `id, warehouseId, materialId, lotId, weightKg (12,3), remainingKg (12,3), costPerKg (12,4), totalCost (12,2), costCharged (12,2, default "0"), status ("open" | "finished"), openedReceiptId, finishedReceiptId (nullable), openedAt, finishedAt (nullable)`.
- `packingFilmRolls.filmRollId` (nullable; null on rows saved before this change).
- `pickWholeRollLot(lots: LotBalance[], weightKg: string): LotBalance | null`: the oldest lot (by `firstPurchasedAt`, then `lotId`) whose quantity ≥ weight.

- [ ] **Step 1: Failing test.** Create `src/lib/production/film-roll-lot.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { pickWholeRollLot } from "./film-roll-lot";

const lot = (lotId: string, quantity: string, day: string) => ({ lotId, unitPrice: "520", quantity, firstPurchasedAt: `2026-10-${day}T00:00:00Z` });

describe("lot for a whole roll", () => {
  it("takes the oldest lot that holds the whole roll", () => {
    expect(pickWholeRollLot([lot("b", "40", "05"), lot("a", "10", "01"), lot("c", "40", "09")], "30")?.lotId).toBe("b");
  });
  it("returns null when no single lot holds it", () => {
    expect(pickWholeRollLot([lot("a", "20", "01"), lot("b", "15", "02")], "30")).toBeNull();
  });
});
```

- [ ] **Step 2: Run.** Expect FAIL. Then create `src/lib/production/film-roll-lot.ts`:

```ts
import Big from "big.js";
import type { LotBalance } from "@/lib/inventory/material-lots";

// A roll is one physical roll from one purchase: it comes whole from the oldest lot that holds it.
export function pickWholeRollLot(lots: LotBalance[], weightKg: string) {
  const sorted = [...lots].sort((a, b) => new Date(a.firstPurchasedAt).getTime() - new Date(b.firstPurchasedAt).getTime() || a.lotId.localeCompare(b.lotId));
  return sorted.find((lot) => new Big(lot.quantity).gte(weightKg)) ?? null;
}
```

Run again. Expect PASS.

- [ ] **Step 3: Schema.** In `production-schema.ts`:
  - Make sure `sql` from `drizzle-orm` and `check` from `drizzle-orm/pg-core` are imported (add them if missing). Import `warehouses` and `materialLots` from `./inventory-schema` if they aren't imported already.
  - Add **before** `packingFilmRolls`:

```ts
// Every physical film roll put on the packing machine. It leaves stock whole when put on.
// One open roll per film per factory floor; it carries from packing to packing until finished.
// Each packing is charged its film at costPerKg; the packing that finishes it takes the rest of totalCost.
export const filmRolls = pgTable("film_rolls", {
  id: text("id").primaryKey().$defaultFn(() => createId()),
  warehouseId: text("warehouse_id").notNull().references(() => warehouses.id),
  materialId: text("material_id").notNull().references(() => packagingMaterials.id),
  lotId: text("lot_id").notNull().references(() => materialLots.id),
  weightKg: decimal("weight_kg", { precision: 12, scale: 3 }).notNull(),
  remainingKg: decimal("remaining_kg", { precision: 12, scale: 3 }).notNull(),
  costPerKg: decimal("cost_per_kg", { precision: 12, scale: 4 }).notNull(),
  totalCost: decimal("total_cost", { precision: 12, scale: 2 }).notNull(),
  costCharged: decimal("cost_charged", { precision: 12, scale: 2 }).notNull().default("0"),
  status: text("status").notNull().default("open"),
  openedReceiptId: text("opened_receipt_id").notNull().references(() => batchPackingReceipts.id),
  finishedReceiptId: text("finished_receipt_id").references(() => batchPackingReceipts.id),
  openedAt: timestamp("opened_at").notNull().defaultNow(),
  finishedAt: timestamp("finished_at"),
}, t => [
  uniqueIndex("film_rolls_one_open_idx").on(t.warehouseId, t.materialId).where(sql`${t.status} = 'open'`),
  check("film_rolls_status_check", sql`${t.status} IN ('open', 'finished')`),
  check("film_rolls_amounts_check", sql`${t.remainingKg} >= 0 AND ${t.remainingKg} <= ${t.weightKg} AND ${t.costCharged} <= ${t.totalCost}`),
]);
```

  - In `packingFilmRolls`, add after `materialId`:

```ts
  // The physical roll. Null on lines saved before rolls carried between packings.
  filmRollId: text("film_roll_id").references(() => filmRolls.id),
```

- [ ] **Step 4: Generate.** `bun run db:generate`. Check the SQL: only `CREATE TABLE "film_rolls"` (with FKs, the partial unique index and two checks) and `ALTER TABLE "packing_film_rolls" ADD COLUMN "film_roll_id"` plus its FK. Anything else: stop and report. Don't edit it. Then run `podman compose up -d && bun run db:migrate`.

- [ ] **Step 5: Commit.**

```bash
git add src/db/schemas/production-schema.ts src/db/migrations src/lib/production/film-roll-lot.ts src/lib/production/film-roll-lot.test.ts
git commit -m "feat(db): track each film roll and keep one open roll per film"
```

---

### Task 3: Packing continues, charges and finishes rolls

**Files:** Modify `batch-packing-core.server.ts`. Test: `src/__tests__/integration/packing-actual-use.test.ts`, `src/__tests__/integration/actual-use-flow.test.ts`.

**Interfaces:**
- Consumes: `filmRollUse` (Task 1); `filmRolls`, `packingFilmRolls.filmRollId`, `pickWholeRollLot` (Task 2); `listLotBalances`, `takeLotPicks` from `@/lib/inventory/material-lots.server`.
- Produces: film lot-pick items are `{ materialId, rolls, picks: [] }`. `packingMaterialUseSchema.picks` becomes `z.array(lotPickSchema).max(50)` (empty allowed). Counted packaging still needs picks (`takeLotPicks` refuses an empty set for a positive need).

- [ ] **Step 1: Failing integration test.** In `packing-actual-use.test.ts`, import `filmRolls` with `packingFilmRolls`. Replace the first test (`"takes film rolls from picked lots, ..."`) with:

```ts
  it("carries an unfinished roll to the next packing and charges its leftover when finished", () => fixture(async (tx, f) => {
    await tx.update(packagingMaterials).set({ measuredInKg: true, weightPerPack: "1.000", pricePerKg: "520", costPerUnit: "520" }).where(eq(packagingMaterials.id, f.primary.id));
    const shopperRef = { materialType: "packaging" as const, materialId: f.primary.id };
    await lockMaterialStock(tx, [f.warehouse.id], [shopperRef]);
    const shopperLot = await findOrCreateLot(tx, shopperRef, "520");
    await moveLotStock(tx, { ref: shopperRef, lotId: shopperLot.id, warehouseId: f.warehouse.id, delta: "5", sourceType: "purchase" });
    await moveLotStock(tx, { ref: shopperRef, lotId: f.packLot.id, warehouseId: f.warehouse.id, delta: "-10000", sourceType: "adjustment" });
    const film = (rolls: { weightKg: string; finished: boolean; packs?: number; carriedRollId?: string }[]) => ({ materialId: f.primary.id, rolls, picks: [] });
    const cartons = (n: number) => ({ materialId: f.master.id, taken: String(n), picks: [{ lotId: f.cartonLot.id, quantity: String(n) }] });

    // Packing 1: 27 cartons × 40 = 1,080 packs of 1 g. Roll A 1 kg finished after 900 packs (0.1 kg loss). Roll B 2 kg carries on (180 packs).
    const lines1 = [{ recipeId: f.formats[0].id, fullCartons: 27, partialPacks: 0, loosePacks: 0 }];
    await expect(recordBatchPackingCore(tx, { ...f.input, lines: lines1, lotPicks: [film([{ weightKg: "6", finished: false }]), cartons(27)] }, f.actor))
      .rejects.toThrow("no single lot has 6 kg");
    const first = await recordBatchPackingCore(tx, { ...f.input, lines: lines1, lotPicks: [film([{ weightKg: "1", finished: true, packs: 900 }, { weightKg: "2", finished: false }]), cartons(27)] }, f.actor);
    const [use1] = await tx.select().from(packingMaterialUse).where(and(eq(packingMaterialUse.receiptId, first.receiptId), eq(packingMaterialUse.materialId, f.primary.id)));
    // Charged: roll A whole (520) + 0.18 kg of roll B (93.60). Loss cost = 520 − 0.9 × 520.
    expect([use1.usedQuantity, use1.extraQuantity, use1.totalCost, use1.extraCost, use1.lossShoppers]).toEqual(["1.180", "0.100", "613.60", "52.00", 100]);
    const [open] = await tx.select().from(filmRolls).where(and(eq(filmRolls.materialId, f.primary.id), eq(filmRolls.status, "open")));
    expect([open.weightKg, open.remainingKg, open.totalCost, open.costCharged, open.costPerKg]).toEqual(["2.000", "1.820", "1040.00", "93.60", "520.0000"]);

    // Packing 2 must continue roll B.
    const lines2 = [{ recipeId: f.formats[0].id, fullCartons: 20, partialPacks: 0, loosePacks: 0 }]; // 800 packs
    const input2 = { ...f.input, requestId: randomUUID(), lines: lines2 };
    await expect(recordBatchPackingCore(tx, { ...input2, lotPicks: [film([{ weightKg: "2", finished: false }]), cartons(20)] }, f.actor))
      .rejects.toThrow("has a roll on the machine with 1.82 kg left. Continue it first.");
    await expect(recordBatchPackingCore(tx, { ...input2, lotPicks: [film([{ weightKg: "1.82", finished: false, carriedRollId: "stale" }]), cartons(20)] }, f.actor))
      .rejects.toThrow("The roll on the machine changed. Reload packing.");
    // Roll B (1.82 kg left) finished after 700 packs = 0.7 kg, so 1.12 kg loss. Roll C 2 kg carries on with the last 100 packs.
    const second = await recordBatchPackingCore(tx, { ...input2, lotPicks: [film([{ weightKg: "9", finished: true, packs: 700, carriedRollId: open.id }, { weightKg: "2", finished: false }]), cartons(20)] }, f.actor);
    const [use2] = await tx.select().from(packingMaterialUse).where(and(eq(packingMaterialUse.receiptId, second.receiptId), eq(packingMaterialUse.materialId, f.primary.id)));
    // Charged: rest of roll B (1040 − 93.60 = 946.40) + 0.1 kg of roll C (52.00). Loss cost = 946.40 − 0.7 × 520.
    expect([use2.usedQuantity, use2.extraQuantity, use2.totalCost, use2.extraCost, use2.lossShoppers]).toEqual(["1.920", "1.120", "998.40", "582.40", 1120]);
    const rolls = await tx.select().from(filmRolls).where(eq(filmRolls.materialId, f.primary.id)).orderBy(filmRolls.openedAt, filmRolls.weightKg);
    expect(rolls.map((roll) => [roll.weightKg, roll.remainingKg, roll.status, roll.costCharged])).toEqual(expect.arrayContaining([
      ["1.000", "0.000", "finished", "520.00"], ["2.000", "0.000", "finished", "1040.00"], ["2.000", "1.900", "open", "52.00"],
    ]));
    const lines = await tx.select().from(packingFilmRolls).where(eq(packingFilmRolls.receiptId, second.receiptId)).orderBy(packingFilmRolls.position);
    expect(lines.map((line) => [line.filmRollId === open.id, line.weightKg, line.packs, line.lossKg])).toEqual([[true, "1.820", 700, "1.120"], [false, "2.000", 100, "0.000"]]);
  }));
```

Note: the carried roll's typed `weightKg` ("9") is ignored. The server uses the DB's kg left.

In `actual-use-flow.test.ts`, change the shopper pick to `{ materialId: f.shopper.id, rolls: [{ weightKg: "1.2", finished: true }], picks: [] }`. Its expectations stay the same: a 1.2 kg roll put on and finished in one packing charges 624.

- [ ] **Step 2: Run.** `TEST_DATABASE_URL=$TEST_URL DATABASE_URL=$TEST_URL bun run test src/__tests__/integration/packing-actual-use.test.ts`. Expect FAIL. With no test DB it skips; say so in the report.

- [ ] **Step 3: Schema change.** In `packingMaterialUseSchema`, add `picks: z.array(lotPickSchema).max(50),` (import `lotPickSchema` from `@/lib/inventory/material-lots`) so film may send none.

- [ ] **Step 4: Film branch.** Imports: add `filmRolls` to the production-schema import; `listLotBalances` to the material-lots.server import; `pickWholeRollLot` from `@/lib/production/film-roll-lot`; `createId` from `@paralleldrive/cuid2`.

Before the materials loop, next to `rollRows`, add:

```ts
  type RollWrite = { insert?: typeof filmRolls.$inferInsert; update?: { id: string; remainingKg: string; costCharged: string; finished: boolean } };
  const rollWrites: RollWrite[] = [];
```

Replace the `if (material.measuredInKg) { ... }` block, and make the `takeLotPicks` call and `totalCost` line apply only to counted packaging, so the loop body reads:

```ts
    let picked: { lotId: string; quantity: string; unitPrice: string; totalCost: string }[];
    let extraCost = new Big(0);
    if (material.measuredInKg) {
      // The film's open roll on this floor, if any, must be continued as roll 1.
      const [open] = await tx.select().from(filmRolls)
        .where(and(eq(filmRolls.warehouseId, run.warehouseId), eq(filmRolls.materialId, materialId), eq(filmRolls.status, "open"))).for("update");
      const typedRolls = chosen.rolls ?? [];
      const carriedId = typedRolls[0]?.carriedRollId;
      if (open && !carriedId) throw new Error(`${material.name} has a roll on the machine with ${new Big(open.remainingKg).toString()} kg left. Continue it first.`);
      if (carriedId && carriedId !== open?.id) throw new Error("The roll on the machine changed. Reload packing.");
      const rolls = typedRolls.map((roll, index) => (index === 0 && open ? { ...roll, weightKg: open.remainingKg } : roll));
      film = filmRollUse({ name: material.name, rolls, totalPacks: need.total.toNumber(), gramsPerPack: material.weightPerPack });
      used = film.chargedKg;
      extra = new Big(film.lossKg);
      picked = [];
      for (const roll of film.rolls) {
        let rollId: string;
        let costPerKg: Big;
        let left: Big; // cost not yet charged on this roll
        let lotId: string;
        let alreadyCharged = new Big(0);
        if (roll.carried) {
          rollId = open!.id; lotId = open!.lotId; costPerKg = new Big(open!.costPerKg);
          alreadyCharged = new Big(open!.costCharged); left = new Big(open!.totalCost).minus(alreadyCharged);
        } else {
          // A new roll leaves stock whole, from the oldest lot that holds it.
          const lot = pickWholeRollLot(await listLotBalances(tx, run.warehouseId, { materialType: "packaging", materialId }), roll.weightKg);
          if (!lot) throw new Error(`${material.name}: no single lot has ${new Big(roll.weightKg).toString()} kg for this roll. Check stock.`);
          const [taken] = await takeLotPicks(tx, { warehouseId: run.warehouseId, ref: { materialType: "packaging", materialId }, name: material.name, unit, required: roll.weightKg, picks: [{ lotId: lot.lotId, quantity: roll.weightKg }], sourceType: "packing", sourceId: data.requestId });
          rollId = createId(); lotId = taken.lotId; left = new Big(taken.totalCost);
          costPerKg = new Big(taken.totalCost).div(roll.weightKg);
          rollWrites.push({ insert: { id: rollId, warehouseId: run.warehouseId, materialId, lotId, weightKg: roll.weightKg, remainingKg: roll.weightKg, costPerKg: costPerKg.toFixed(4), totalCost: new Big(taken.totalCost).toFixed(2), costCharged: "0", status: "open", openedReceiptId: "" } });
        }
        // A finished roll charges all its remaining cost; otherwise only the film used, never more than is left.
        const usedCost = costPerKg.times(roll.filmUsedKg).round(2);
        const charge = roll.finished ? left : (usedCost.gt(left) ? left : usedCost);
        if (roll.finished) extraCost = extraCost.plus(charge.minus(usedCost.gt(charge) ? charge : usedCost));
        picked.push({ lotId, quantity: roll.chargedKg, unitPrice: costPerKg.toFixed(4), totalCost: charge.toFixed(2) });
        rollWrites.push({ update: { id: rollId, remainingKg: roll.leftKg, costCharged: alreadyCharged.plus(charge).toFixed(2), finished: roll.finished } });
        rollRows.push({ materialId, filmRollId: rollId, position: roll.position, weightKg: roll.weightKg, packs: roll.packs, filmUsedKg: roll.filmUsedKg, finished: roll.finished, lossKg: roll.lossKg });
      }
    } else {
      // (existing counted branch, unchanged)
      ...
      picked = await takeLotPicks(tx, { warehouseId: run.warehouseId, ref: { materialType: "packaging", materialId }, name: material.name, unit, required: used, picks: chosen.picks, sourceType: "packing", sourceId: data.requestId, oldestFirst: true });
      const counted = picked.reduce((sum, lot) => sum.plus(lot.totalCost), new Big(0));
      extraCost = extra.gt(0) ? counted.times(extra).div(used).round(2) : new Big(0);
    }
    const totalCost = picked.reduce((sum, lot) => sum.plus(lot.totalCost), new Big(0));
```

Then:
- The `useRows.push` stays, but uses this `totalCost` and `extraCost`.
- Delete the old `if (film) rollRows.push(...)` line (roll rows are now pushed inside the film branch).
- The `for (const lot of picked)` share split stays unchanged. For film, `lot.quantity` is the charged KG and `lot.totalCost` the charge, so formats share film cost by packs.

Note: in `packingFilmRolls` rows, `weightKg` for a carried roll is its kg left at the start of this packing (`roll.weightKg` after the substitution above). That matches the test.

After the receipt insert, and **before** `rollRows` are inserted (the FK needs the roll to exist), apply the roll writes:

```ts
  for (const write of rollWrites) {
    if (write.insert) await tx.insert(filmRolls).values({ ...write.insert, openedReceiptId: receipt.id });
  }
  for (const write of rollWrites) {
    if (!write.update) continue;
    const { id, remainingKg, costCharged, finished } = write.update;
    await tx.update(filmRolls).set({ remainingKg, costCharged, ...(finished ? { status: "finished", finishedReceiptId: receipt.id, finishedAt: new Date() } : {}) }).where(eq(filmRolls.id, id));
  }
```

Keep `if (rollRows.length) await tx.insert(packingFilmRolls)...` after these loops. The partial unique index guarantees one open roll: the old open roll is either finished or continued, and only the last roll of a packing can be left open.

- [ ] **Step 5: Run.** The integration tests (with a test DB) are expected to PASS: `packing-actual-use`, `actual-use-flow`, `batch-packing`, `production-loss`. Then `bun run test src/lib/production`, then `bun run typecheck`. The client still uses `takenKg` in `film-rolls-editor.tsx` until Task 5. If typecheck fails only there, note it and continue.

- [ ] **Step 6: Commit.**

```bash
git add src/server-functions/manufacturing/packaging/batch-packing-core.server.ts src/__tests__/integration/packing-actual-use.test.ts src/__tests__/integration/actual-use-flow.test.ts
git commit -m "feat(production): carry the open film roll between packings and charge its leftover when finished"
```

---

### Task 4: Open rolls on the server (context + read-only list)

**Files:** Modify `get-batch-packing-context-fn.ts`. Create `get-open-film-rolls-fn.ts`.

**Interfaces:**
- The context gains `openRolls: { id: string; materialId: string; weightKg: string; remainingKg: string; batchId: string; openedAt: Date }[]` for `run.warehouseId`.
- `getOpenFilmRollsFn()` returns `{ id, film, floor, weightKg, remainingKg, batchId, openedAt }[]` across all floors, ordered by film name. It's allowed for `manufacturing.run.manage`, `manufacturing.run.read` or `manufacturing.view`; anyone else gets an error.

- [ ] **Step 1: Context.** In `get-batch-packing-context-fn.ts`, import `filmRolls`. Before `return {`:

```ts
    const openRolls = await tx.select({ id: filmRolls.id, materialId: filmRolls.materialId, weightKg: filmRolls.weightKg, remainingKg: filmRolls.remainingKg, batchId: mixingRuns.batchId, openedAt: filmRolls.openedAt })
      .from(filmRolls)
      .innerJoin(batchPackingReceipts, eq(batchPackingReceipts.id, filmRolls.openedReceiptId))
      .innerJoin(mixingRuns, eq(mixingRuns.id, batchPackingReceipts.mixingRunId))
      .where(and(eq(filmRolls.warehouseId, run.warehouseId), eq(filmRolls.status, "open")));
```

Add `openRolls,` to the returned object.

- [ ] **Step 2: List function.** Create `src/server-functions/manufacturing/packaging/get-open-film-rolls-fn.ts`:

```ts
import { createServerFn } from "@tanstack/react-start";
import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { batchPackingReceipts, filmRolls, mixingRuns } from "@/db/schemas/production-schema";
import { packagingMaterials, warehouses } from "@/db/schemas/inventory-schema";
import { requireAuthMiddleware } from "@/lib/middlewares";
import { hasPermission } from "@/lib/rbac";

// Read-only: film rolls on the machine, waiting to be continued.
export const getOpenFilmRollsFn = createServerFn()
  .middleware([requireAuthMiddleware])
  .handler(async ({ context }) => {
    const permissions = context.authContext.permissions;
    if (!["manufacturing.run.manage", "manufacturing.run.read", "manufacturing.view"].some((key) => hasPermission(permissions, key)))
      throw new Error("You do not have permission to view film rolls");
    return db.select({ id: filmRolls.id, film: packagingMaterials.name, floor: warehouses.name, weightKg: filmRolls.weightKg, remainingKg: filmRolls.remainingKg, batchId: mixingRuns.batchId, openedAt: filmRolls.openedAt })
      .from(filmRolls)
      .innerJoin(packagingMaterials, eq(packagingMaterials.id, filmRolls.materialId))
      .innerJoin(warehouses, eq(warehouses.id, filmRolls.warehouseId))
      .innerJoin(batchPackingReceipts, eq(batchPackingReceipts.id, filmRolls.openedReceiptId))
      .innerJoin(mixingRuns, eq(mixingRuns.id, batchPackingReceipts.mixingRunId))
      .where(eq(filmRolls.status, "open"))
      .orderBy(asc(packagingMaterials.name));
  });
```

Check that `hasPermission` accepts these exact keys (grep the existing uses in `get-batch-packing-context-fn.ts`). Use the same keys.

- [ ] **Step 3: Typecheck and commit.**

```bash
bun run typecheck
git add src/server-functions/manufacturing/packaging/get-batch-packing-context-fn.ts src/server-functions/manufacturing/packaging/get-open-film-rolls-fn.ts
git commit -m "feat(packaging): read open film rolls for packing and for managers"
```

---

### Task 5: Packing screen continues the roll on the machine

**Files:** Modify `packing-draft.ts`, `film-rolls-editor.tsx`, `format-materials.tsx`, `material-use-row.tsx` and `batch-packing-form.tsx`. Tests: `packing-material-use.behavior.test.tsx` and `batch-packing-form.behavior.test.tsx`.

**Interfaces:**
- `FilmRollDraft` gains `carriedRollId: string` (`""` for a new roll). The draft schema field uses `z.string().default("")`. `rollsInput` passes `carriedRollId` only when it isn't empty.
- `type OpenRoll = { id: string; remainingKg: string; batchId: string }`.
- `FilmRollsEditor` gains the props `openRoll: OpenRoll | null` and `lots: LotBalance[]`. `FormatMaterialItem` gains `openRoll: OpenRoll | null`. `materialUseErrors` and `stockOutFor` gain an optional `openRoll` in their input.

- [ ] **Step 1: Failing behaviour tests.** In `packing-material-use.behavior.test.tsx`, film tests render `FilmRollsEditor` (or the row) without an open roll today. Change their render helper to pass `openRoll={null}` and `lots={[{ lotId: "l1", unitPrice: "520", quantity: "100.000", firstPurchasedAt: "2026-10-01T00:00:00Z" }]}`. Replace any "From stock … · Loss …" expectations with "New stock … · Loss …" (the label changes in Step 3; the values stay the same for new rolls). Then add:

```tsx
  it("continues the roll already on the machine as roll 1, not editable", () => {
    render(<FilmRollsEditor name="Film" rolls={[]} totalPacks={1000} gramsPerPack="5" disabled={false} onChange={() => {}}
      openRoll={{ id: "r1", remainingKg: "25.000", batchId: "A0006" }} lots={[]} />);
    expect(screen.getByText("On the machine · 25 kg left · from A0006")).toBeTruthy();
    expect(screen.queryByLabelText("Film roll 1 weight (kg)")).toBeNull();
    expect(screen.getByText("New stock 0.000 kg · Loss 0.000 kg")).toBeTruthy();
  });

  it("says when no single lot holds a new roll", () => {
    function Editor() {
      const [rolls, setRolls] = useState<FilmRollDraft[]>([]);
      return <FilmRollsEditor name="Film" rolls={rolls} totalPacks={100} gramsPerPack="5" disabled={false} onChange={setRolls}
        openRoll={null} lots={[{ lotId: "l1", unitPrice: "520", quantity: "10.000", firstPurchasedAt: "2026-10-01T00:00:00Z" }]} />;
    }
    render(<Editor />);
    fireEvent.change(screen.getByLabelText("Film roll 1 weight (kg)"), { target: { value: "30" } });
    expect(screen.getByText("No single lot has 30 kg. Check stock.")).toBeTruthy();
  });
```

Import `FilmRollsEditor` from `@/components/packaging/film-rolls-editor` and `type FilmRollDraft` from `@/components/packaging/packing-draft`.

In `batch-packing-form.behavior.test.tsx`, give `context()` an `openRolls: []` field. Change the existing film test `"takes film rolls inside the pack format card..."` to expect no lot picker for film (`expect(within(card).queryByLabelText(/^Lot /)).toBeNull()`). Then add:

```ts
  it("sends the open roll as roll 1 and no lot picks for film", async () => {
    mocks.context.mockResolvedValue({
      ...context(),
      formats: [format("300", "Rs.300", "1000", 0)],
      materials: [{ id: "pouch", name: "Film", measuredInKg: true, weightPerPack: "5.000" }, { id: "carton", name: "Carton", measuredInKg: false, weightPerPack: null }],
      openRolls: [{ id: "r1", materialId: "pouch", weightKg: "30.000", remainingKg: "25.000", batchId: "A0006", openedAt: "2026-12-08T06:00:00Z" }],
    });
    mount();
    await add("300");
    count("Rs.300: Loose packs", "100");
    fireEvent.click(screen.getByRole("button", { name: "Review packing" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm & add to finished goods" }));
    await screen.findByText("Packing saved");
    expect(mocks.record.mock.calls[0][0].data.lotPicks).toEqual([
      { materialId: "pouch", picks: [], rolls: [{ weightKg: "25.000", finished: false, carriedRollId: "r1" }] },
    ]);
  });
```

- [ ] **Step 2: Run.** `bun run test src/__tests__/packing-material-use.behavior.test.tsx src/__tests__/batch-packing-form.behavior.test.tsx`. Expect FAIL.

- [ ] **Step 3: Implement.**

**`packing-draft.ts`:**
- `filmRollDraftSchema` adds `carriedRollId: z.string().default("")`.
- `emptyFilmRoll` returns `carriedRollId: ""`.
- Add `export const carriedFilmRoll = (roll: { id: string; remainingKg: string }): FilmRollDraft => ({ weightKg: roll.remainingKg, finished: false, packs: "", carriedRollId: roll.id });`
- In `rollsInput`, add `...(roll.carriedRollId ? { carriedRollId: roll.carriedRollId } : {}),`.

**`film-rolls-editor.tsx`:**
- Add the props `openRoll` and `lots` and export `type OpenRoll`.
- Replace `const rolls = saved.length ? saved : [emptyFilmRoll()];` with:

```tsx
  // The open roll is always roll 1. A saved draft for a roll that is no longer on the machine starts again.
  const start = openRoll ? carriedFilmRoll(openRoll) : emptyFilmRoll();
  const stale = saved.length > 0 && (saved[0].carriedRollId || "") !== (openRoll?.id ?? "");
  const rolls = saved.length && !stale ? saved.map((roll, at) => (at === 0 && openRoll ? { ...roll, weightKg: openRoll.remainingKg } : roll)) : [start];
```

  `onChange` always receives the full `rolls` array, as now.
- In the row render, when `roll.carriedRollId` is set, render this instead of the weight `Input`:

```tsx
              <span className="text-sm">{`On the machine · ${new Big(openRoll!.remainingKg).toString()} kg left · from ${openRoll!.batchId}`}</span>
```

  (import `Big`).
- For each new roll whose weight is a valid number, show a lot note under it:

```tsx
  const lotFor = (weightKg: string) => { try { return pickWholeRollLot(lots, weightKg); } catch { return null; } };
  ...
  {!roll.carriedRollId && /^\d+(?:\.\d{1,3})?$/.test(roll.weightKg.trim()) && !lotFor(roll.weightKg) && (
    <p className="w-full text-sm text-destructive">{`No single lot has ${new Big(roll.weightKg).toString()} kg. Check stock.`}</p>
  )}
```

  (import `pickWholeRollLot` from `@/lib/production/film-roll-lot`).
- The footer total becomes `New stock ${result.newStockKg} kg · Loss ${result.lossKg} kg`. Show it when `result` exists and (`typed` or `openRoll`) is true. Here `typed` also counts a carried roll as typed.
- "Remove" stays only for rolls after the first. Roll 1 (carried or new) can't be removed.

**`material-use-row.tsx`:**
- `RowInput` gains `openRoll?: { id: string; remainingKg: string } | null`.
- `filmFor` builds rolls as in the editor: if `openRoll` is set and the saved rolls are empty or stale, use `[carriedFilmRoll(openRoll)]`; else the saved rolls with roll 1's weight replaced by `openRoll.remainingKg`.
- `stockOutFor`'s film branch returns `new Big(filmFor(input).newStockKg).toString()`. It's only used for display now.

**`format-materials.tsx`:**
- `FormatMaterialItem` gains `openRoll: OpenRoll | null`.
- Pass `openRoll={item.openRoll}` and `lots={item.lots}` to `FilmRollsEditor`.
- For `item.measuredInKg`, render **no** lot picker and no "pick lots" text. Keep the `!item.inUse && item.counted` "Not used by these counts" line for film too.

**`batch-packing-form.tsx`:**
- In `materialItem`, add `openRoll: openRollFor(materialId)`, where:

```ts
  const openRollFor = (materialId: string) => {
    const roll = data.openRolls.find((item) => item.materialId === materialId);
    return roll ? { id: roll.id, remainingKg: roll.remainingKg, batchId: roll.batchId } : null;
  };
```

- In the `needed` list, pass `openRoll: openRollFor(materialId)` into `stockOutFor` and keep it on the item.
- In `lotsValid`, for `item.measuredInKg` check only `materialUseErrors({ ..., openRoll: item.openRoll })` plus that every new roll has a whole-roll lot (`rollsInput(...)` rolls without `carriedRollId` must give `pickWholeRollLot(item.lots, roll.weightKg)`). Skip `lotPicksValid`.
- In `confirm()`, the film branch sends `picks: []` and `rolls: rollsInput(effectiveRolls)`. `effectiveRolls` is the same rolls the editor shows: compute it with an exported helper `effectiveRolls(saved, openRoll)` in `film-rolls-editor.tsx`, the rolls logic from above moved into a function. Use it in the editor, in `filmFor` and here.
- `lots` must be loaded for film too. The `useMaterialLots` call already covers every material in `needs`.

- [ ] **Step 4: Run tests and typecheck.** `bun run test src/__tests__/packing-material-use.behavior.test.tsx src/__tests__/batch-packing-form.behavior.test.tsx src/lib/production`. Expect PASS. Then `bun run typecheck`: no errors, and `grep -rn "takenKg" src` must show no hits.

- [ ] **Step 5: Commit.**

```bash
git add src/components/packaging src/__tests__/packing-material-use.behavior.test.tsx src/__tests__/batch-packing-form.behavior.test.tsx
git commit -m "feat(packaging): continue the film roll on the machine when packing"
```

---

### Task 6: Read-only open rolls list

**Files:** Create `src/components/packaging/open-film-rolls.tsx` and `src/__tests__/open-film-rolls.behavior.test.tsx`. Modify `src/routes/_protected/manufacturing/packaging/index.tsx`.

**Interfaces:** `OpenFilmRolls()`. It reads `getOpenFilmRollsFn` with TanStack Query key `["film-rolls", "open"]`. If the call errors (no permission), it renders nothing.

- [ ] **Step 1: Failing test.** Create `src/__tests__/open-film-rolls.behavior.test.tsx`:

```tsx
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";

const list = vi.hoisted(() => vi.fn());
vi.mock("@/server-functions/manufacturing/packaging/get-open-film-rolls-fn", () => ({ getOpenFilmRollsFn: list }));
import { OpenFilmRolls } from "@/components/packaging/open-film-rolls";

const mount = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><OpenFilmRolls /></QueryClientProvider>);

describe("film rolls on the machine", () => {
  it("lists each open roll, read-only", async () => {
    list.mockResolvedValue([{ id: "r1", film: "Nice 5 kg Pouch", floor: "Factory floor", weightKg: "30.000", remainingKg: "25.000", batchId: "A0006", openedAt: "2026-12-08T06:00:00Z" }]);
    mount();
    expect(await screen.findByText("Nice 5 kg Pouch")).toBeTruthy();
    expect(screen.getByText("25 of 30 kg left")).toBeTruthy();
    expect(screen.getByText("A0006")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("says when no roll is on the machine", async () => {
    list.mockResolvedValue([]);
    mount();
    expect(await screen.findByText("No film roll is open.")).toBeTruthy();
  });
});
```

- [ ] **Step 2: Run.** Expect FAIL. Then create `src/components/packaging/open-film-rolls.tsx`:

```tsx
import Big from "big.js";
import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { getOpenFilmRollsFn } from "@/server-functions/manufacturing/packaging/get-open-film-rolls-fn";

const plain = (value: string) => new Big(value).toString();
const when = (value: Date | string) => new Intl.DateTimeFormat("en-PK", { dateStyle: "medium", timeZone: "Asia/Karachi" }).format(new Date(value));

// Read-only: rolls on the machine that the next packing of that film will continue.
export function OpenFilmRolls() {
  const query = useQuery({ queryKey: ["film-rolls", "open"], queryFn: () => getOpenFilmRollsFn() });
  if (query.isError || !query.data) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Film rolls on the machine</CardTitle>
        <CardDescription>The next packing of each film continues its roll.</CardDescription>
      </CardHeader>
      <CardContent>
        {query.data.length === 0 ? (
          <p className="text-sm text-muted-foreground">No film roll is open.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow><TableHead>Film</TableHead><TableHead>Floor</TableHead><TableHead>Left</TableHead><TableHead>Put on in batch</TableHead><TableHead>On since</TableHead></TableRow>
            </TableHeader>
            <TableBody>
              {query.data.map((roll) => (
                <TableRow key={roll.id}>
                  <TableCell>{roll.film}</TableCell>
                  <TableCell>{roll.floor}</TableCell>
                  <TableCell className="tabular-nums">{`${plain(roll.remainingKg)} of ${plain(roll.weightKg)} kg left`}</TableCell>
                  <TableCell>{roll.batchId}</TableCell>
                  <TableCell>{when(roll.openedAt)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}
```

- [ ] **Step 3: Show it.** In `routes/_protected/manufacturing/packaging/index.tsx`, import `OpenFilmRolls`. Render `<OpenFilmRolls />` inside `<div className="flex-1 py-8 flex flex-col">`, above the `Suspense`, wrapped in `<div className="mb-6">`.

Also add `["film-rolls"]` to the key list in `useRefreshBatchPacking` (`src/hooks/manufacturing/packaging/use-batch-packing.ts`), so the list refreshes after a packing.

- [ ] **Step 4: Run and commit.**

```bash
bun run test src/__tests__/open-film-rolls.behavior.test.tsx && bun run typecheck
git add src/components/packaging/open-film-rolls.tsx src/__tests__/open-film-rolls.behavior.test.tsx src/routes/_protected/manufacturing/packaging/index.tsx src/hooks/manufacturing/packaging/use-batch-packing.ts
git commit -m "feat(packaging): show film rolls on the machine, read-only"
```

---

### Task 7: Final checks (once, after all tasks)

- [ ] `bun run test && bun run typecheck`. All pass. Integration suites skip without `TEST_DATABASE_URL`; run them with it when a test DB is available.
- [ ] `bun run build`. Expect success.
- [ ] `graphify update .`
- [ ] One review and one browser walkthrough (`bun run dev`):
  - Batch 1, "Nice 5 Kg Pack": new roll 30 kg, 1,000 packs at 52 g, i.e. 52 kg. Use a smaller pack count so the roll isn't overrun, e.g. 100 packs = 5.2 kg. Leave the roll unfinished and confirm. Packing records then shows "24.8 of 30 kg left".
  - Batch 2, same format: roll 1 shows "On the machine · 24.8 kg left · from <batch 1>", with no weight box. Finish it after some packs, add a new roll, confirm. The loss shows on batch 2, and the list shows the new roll.
  - Check the loss report's packing tab shows batch 2's film loss.
  - Run the code-review skill once over the branch.
- [ ] Tell the user the changeover note from the spec section.
