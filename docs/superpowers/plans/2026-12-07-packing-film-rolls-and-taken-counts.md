# Packing Film Rolls and Taken Counts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Per the user's standing preference, do **not** run a review or browser walkthrough after each task. Do one review and one browser walkthrough after all tasks are done.

**Goal:** When packing a finished batch, the operator types each film roll's weight by hand and presses "Finish roll" when one runs out. The system works out the film used, the film loss and what comes out of stock. Bottles, cartons and other counted packaging are entered as the count taken, and anything taken above the need is recorded as loss.

**Architecture:** One pure module, `src/lib/production/film-rolls.ts`, does all roll arithmetic. The browser (live preview) and the server (posting) both use it. The batch packing core (`recordBatchPackingCore`) replaces the old "type KG used" input for KG-measured packaging with a list of rolls. It replaces the old "used" input for counted packaging with a "taken" count. Each roll is saved in a new table, `packing_film_rolls`. The taken count is saved in a new nullable column, `packing_material_use.taken_quantity`. The production loss report keeps working unchanged because the film loss is still written into the existing shopper columns (expected, actual, loss).

**Tech Stack:** TanStack Start server functions, Drizzle ORM + PostgreSQL, React + shadcn/ui, big.js, zod, Vitest (+ fast-check, Testing Library).

**Spec:** No separate spec file. The agreed rules are in the "Agreed rules" section below, settled with the user in conversation on 2026-12-07. Treat that section as the spec.

## Agreed rules (the spec)

Example used throughout: one pack takes 5 g of film.

**Film (packaging marked "measured in KG", the existing shopper setting)**
1. For every packing entry the operator types each roll's weight by hand, e.g. Roll 1 = 30 kg. Rolls are never carried from an earlier batch or entry.
2. As soon as pack counts are entered, the total film weight of the packs shows: packs × grams of one pack (already exists: "Total weight of the packs").
3. When a roll runs out, the operator presses **Finish roll**, types how many packs came from that roll, and adds the next roll (typed weight).
4. A finished roll's loss = roll weight − (packs from that roll × grams). Example: 30 kg roll, 5,800 packs = 29 kg, so loss = 1 kg.
5. The last roll's packs are "the rest": total packs − packs from finished rolls.
6. A roll that is not finished when the entry ends has **no loss**. Its leftover is not tracked.
7. Film loss belongs to the packing entry where the roll ran out.
8. Stock out (rule S1) = film used + loss. A finished roll comes out whole (30 kg). An unfinished roll gives only the film its packs used. Example: Roll 1 30 kg finished after 5,800 packs, Roll 2 20 kg unfinished with the last 200 packs gives 30 + 1 = **31 kg out**, 1 kg loss.
9. A roll whose packs need more film than its weight is an error. The roll weight or the pack count is wrong.
10. No reason is asked for film loss. It is measured.

**Counted packaging (bottles, pouches, cartons, caps, stickers)**
11. Before entering pack values, the operator types the **count taken** for this packing (e.g. 1,010 bottles, 45 cartons). There is no pre-fill in the form.
12. Taken above needed = loss (e.g. 1,010 − 1,000 = 10 bottles). Loss needs a reason (existing packing reasons).
13. Taken below needed is **not blocked**. It is recorded, and stock still gives the needed count, because the packs exist.
14. Nothing carries to the next packing. Leftovers never go back to stock. The next packing types a fresh count.
15. Stock out = needed + loss, i.e. the larger of taken and needed.

**Cartons vs loose**
16. Packing can mix full cartons, one part-filled carton and loose packs. Film and bottles follow total packs. Cartons follow physical cartons (full + 1 if partial). Loose-only formats need no carton. All of this already exists and must keep working.

## Global Constraints

- Never hand-edit files under `src/db/migrations/`. Change the schema source, then run `bun run db:generate`.
- Production has real data. Schema changes must be additive (new table, new nullable column).
- Use Podman, never Docker, for local Postgres (port 5433).
- Do not touch order booker self-service routes.
- Money is rounded to 2 decimals, quantities to 3 decimals, using big.js. Never use JS floats for money or KG.
- UI copy: plain, short words. Use "film roll" or "roll", "taken" and "loss".
- After all code changes, run `graphify update .`.
- Work on a branch, not `main`.

## File Structure

| File | Change | Responsibility |
|---|---|---|
| `src/lib/production/film-rolls.ts` | Create | Roll input schema and the roll arithmetic (`filmRollUse`) |
| `src/lib/production/film-rolls.test.ts` | Create | Unit + property tests for roll arithmetic |
| `src/lib/production/material-use.ts` | Modify | Replace `checkPiecesUse` with `checkTakenPieces` and `piecesUse`. Remove `shopperNumbers` and `SHOPPER_OVER_WARNING` (no longer used) |
| `src/lib/production/material-use.test.ts` | Modify | Tests for the taken-count rules |
| `src/db/schemas/production-schema.ts` | Modify | Add `takenQuantity` column and `packingFilmRolls` table |
| `src/db/migrations/*` | Generated | Only via `bun run db:generate` |
| `src/server-functions/manufacturing/packaging/batch-packing-core.server.ts` | Modify | Rolls and taken counts in posting. Save roll rows |
| `src/__tests__/integration/packing-actual-use.test.ts` | Modify | DB tests for rolls, taken counts, and cartons + loose |
| `src/__tests__/integration/actual-use-flow.test.ts` | Modify | Switch old `used` inputs to `rolls` / `taken` |
| `src/components/packaging/packing-draft.ts` | Modify | Draft shape: `taken` + `rolls`, and the `rollsInput` helper |
| `src/components/packaging/film-rolls-editor.tsx` | Create | Roll rows UI: weight, Finish roll, packs, per-roll loss |
| `src/components/packaging/material-use-row.tsx` | Modify | Taken input for pieces, rolls editor for KG |
| `src/components/packaging/batch-packing-form.tsx` | Modify | Wire the new draft fields into lot picking, validation and submission. Show saved rolls |
| `src/__tests__/packing-material-use.behavior.test.tsx` | Modify | Behaviour tests for the row and the rolls editor |
| `src/__tests__/batch-packing-form.behavior.test.tsx` | Modify | Type taken counts before review. Payload uses `taken`. Saved rolls shown |
| `src/server-functions/manufacturing/packaging/get-batch-packing-context-fn.ts` | Modify | Return saved rolls per receipt |

---

### Task 1: Film roll arithmetic

**Files:**
- Create: `src/lib/production/film-rolls.ts`
- Test: `src/lib/production/film-rolls.test.ts`

**Interfaces:**
- Produces:
  - `filmRollInputSchema` (zod): `{ weightKg: string; finished: boolean; packs?: number }`
  - `type FilmRollInput`
  - `MAX_FILM_ROLLS = 20`
  - `filmRollUse(input: { name: string; rolls: FilmRollInput[]; totalPacks: number; gramsPerPack: string | null })` returns
    `{ rolls: { position: number; weightKg: string; finished: boolean; packs: number; filmUsedKg: string; lossKg: string; takenKg: string; leftKg: string }[]; filmUsedKg: string; lossKg: string; takenKg: string; shoppers: { expected: number; actual: number; loss: number } }`. All KG values are strings with 3 decimals. It throws `Error` with an operator-readable message on bad input.

- [ ] **Step 1: Create the branch**

```bash
git checkout -b feat/packing-film-rolls
```

- [ ] **Step 2: Write the failing tests**

Create `src/lib/production/film-rolls.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import Big from "big.js";
import { filmRollUse } from "./film-rolls";

const base = { name: "Film", gramsPerPack: "5" };

describe("film rolls", () => {
  it("one unfinished roll takes only the film in the packs and has no loss", () => {
    const result = filmRollUse({ ...base, totalPacks: 1000, rolls: [{ weightKg: "30", finished: false }] });
    expect([result.filmUsedKg, result.lossKg, result.takenKg]).toEqual(["5.000", "0.000", "5.000"]);
    expect(result.rolls[0]).toMatchObject({ position: 1, packs: 1000, leftKg: "25.000" });
    expect(result.shoppers).toEqual({ expected: 1000, actual: 1000, loss: 0 });
  });

  it("a finished roll comes out whole and its leftover is loss", () => {
    const result = filmRollUse({ ...base, totalPacks: 6000, rolls: [
      { weightKg: "30", finished: true, packs: 5800 },
      { weightKg: "20", finished: false },
    ] });
    expect(result.rolls.map((roll) => [roll.packs, roll.filmUsedKg, roll.lossKg, roll.takenKg])).toEqual([
      [5800, "29.000", "1.000", "30.000"],
      [200, "1.000", "0.000", "1.000"],
    ]);
    expect([result.filmUsedKg, result.lossKg, result.takenKg]).toEqual(["30.000", "1.000", "31.000"]);
    expect(result.shoppers).toEqual({ expected: 6200, actual: 6000, loss: 200 });
  });

  it("a last roll finished at the end gets the rest of the packs and its leftover is loss", () => {
    const result = filmRollUse({ ...base, totalPacks: 5800, rolls: [{ weightKg: "30", finished: true }] });
    expect([result.rolls[0].packs, result.lossKg, result.takenKg]).toEqual([5800, "1.000", "30.000"]);
  });

  it("explains each mistake", () => {
    const at = (rolls: Parameters<typeof filmRollUse>[0]["rolls"], totalPacks = 1000, gramsPerPack: string | null = "5") =>
      () => filmRollUse({ name: "Film", rolls, totalPacks, gramsPerPack });
    expect(at([])).toThrow("Film: add the film roll you put on the machine");
    expect(at([{ weightKg: "", finished: false }])).toThrow("Film roll 1: enter the roll weight in KG, up to 3 decimals");
    expect(at([{ weightKg: "0", finished: false }])).toThrow("Film roll 1: enter the roll weight in KG, up to 3 decimals");
    expect(at([{ weightKg: "30", finished: false }, { weightKg: "20", finished: false }])).toThrow("Film roll 1: finish this roll before adding the next one");
    expect(at([{ weightKg: "30", finished: true }, { weightKg: "20", finished: false }])).toThrow("Film roll 1: enter the packs made from this roll");
    expect(at([{ weightKg: "30", finished: true, packs: 1200 }, { weightKg: "20", finished: false }])).toThrow("Film: packs from finished rolls are more than the 1,000 packs packed");
    expect(at([{ weightKg: "4", finished: false }])).toThrow("Film roll 1: 1,000 packs need 5.000 kg but the roll is 4.000 kg. Check the roll weight or the pack counts.");
    expect(at([{ weightKg: "30", finished: false }], 1000, "0")).toThrow("Film: set the weight of one pack in material setup");
    expect(at([{ weightKg: "30", finished: false }], 1000, null)).toThrow("Film: set the weight of one pack in material setup");
  });

  it("stock out is always film used plus loss", () => {
    fc.assert(fc.property(
      fc.integer({ min: 1, max: 20_000 }), // grams per pack × 1000
      fc.integer({ min: 0, max: 5_000 }), // packs on roll 1
      fc.integer({ min: 0, max: 5_000 }), // packs on roll 2
      fc.integer({ min: 0, max: 50_000 }), // spare grams on roll 1
      fc.boolean(),
      (milligrams, first, second, spare, lastFinished) => {
        const grams = new Big(milligrams).div(1000);
        const firstKg = grams.times(first).div(1000).round(3, Big.roundUp).plus(new Big(spare).div(1000));
        const secondKg = grams.times(second).div(1000).round(3, Big.roundUp).plus(1);
        const result = filmRollUse({ name: "Film", totalPacks: first + second, gramsPerPack: grams.toFixed(3), rolls: [
          { weightKg: firstKg.toFixed(3), finished: true, packs: first },
          { weightKg: secondKg.toFixed(3), finished: lastFinished },
        ] });
        return new Big(result.takenKg).eq(new Big(result.filmUsedKg).plus(result.lossKg)) && new Big(result.lossKg).gte(0);
      },
    ));
  });
});
```

- [ ] **Step 3: Run the tests to check they fail**

Run: `bun run test src/lib/production/film-rolls.test.ts`
Expected: FAIL, cannot resolve `./film-rolls`.

- [ ] **Step 4: Write the module**

Create `src/lib/production/film-rolls.ts`:

```ts
import Big from "big.js";
import { z } from "zod";

// One film roll put on the machine for a packing entry. The weight is typed by hand.
// Every roll except the last must be finished. The last roll's packs are whatever is left.
export const filmRollInputSchema = z.object({
  weightKg: z.string().trim(),
  finished: z.boolean(),
  packs: z.number().int().nonnegative().optional(),
});
export type FilmRollInput = z.infer<typeof filmRollInputSchema>;
export const MAX_FILM_ROLLS = 20;

const kg = (value: Big) => value.toFixed(3);
const count = (value: number) => value.toLocaleString("en-US");

// A finished roll comes out of stock whole and its leftover is loss.
// An unfinished roll gives only the film its packs used. Its leftover is not loss.
export function filmRollUse(input: { name: string; rolls: FilmRollInput[]; totalPacks: number; gramsPerPack: string | null }) {
  let grams = new Big(0);
  try { grams = new Big(input.gramsPerPack || 0); } catch { /* treated as not set */ }
  if (grams.lte(0)) throw new Error(`${input.name}: set the weight of one pack in material setup`);
  if (input.rolls.length === 0) throw new Error(`${input.name}: add the film roll you put on the machine`);
  if (input.rolls.length > MAX_FILM_ROLLS) throw new Error(`${input.name}: at most ${MAX_FILM_ROLLS} rolls in one packing`);
  let packsLeft = input.totalPacks;
  const rolls = input.rolls.map((roll, index) => {
    const label = `${input.name} roll ${index + 1}`;
    const last = index === input.rolls.length - 1;
    if (!/^\d+(?:\.\d{1,3})?$/.test(roll.weightKg) || new Big(roll.weightKg).lte(0)) throw new Error(`${label}: enter the roll weight in KG, up to 3 decimals`);
    if (!last && !roll.finished) throw new Error(`${label}: finish this roll before adding the next one`);
    let packs = packsLeft;
    if (!last) {
      if (roll.packs === undefined || !Number.isSafeInteger(roll.packs) || roll.packs < 0) throw new Error(`${label}: enter the packs made from this roll`);
      if (roll.packs > packsLeft) throw new Error(`${input.name}: packs from finished rolls are more than the ${count(input.totalPacks)} packs packed`);
      packs = roll.packs;
    }
    packsLeft -= packs;
    const weight = new Big(roll.weightKg);
    const filmUsed = grams.times(packs).div(1000).round(3, Big.roundHalfUp);
    if (filmUsed.gt(weight)) throw new Error(`${label}: ${count(packs)} packs need ${kg(filmUsed)} kg but the roll is ${kg(weight)} kg. Check the roll weight or the pack counts.`);
    return {
      position: index + 1, weightKg: kg(weight), finished: roll.finished, packs, filmUsedKg: kg(filmUsed),
      lossKg: kg(roll.finished ? weight.minus(filmUsed) : new Big(0)),
      takenKg: kg(roll.finished ? weight : filmUsed),
      leftKg: kg(roll.finished ? new Big(0) : weight.minus(filmUsed)),
    };
  });
  const sum = (key: "filmUsedKg" | "lossKg" | "takenKg") => kg(rolls.reduce((total, roll) => total.plus(roll[key]), new Big(0)));
  const lossKg = sum("lossKg");
  // Lost film as packs it would have made, so the loss report reads it like before.
  const lossPacks = new Big(lossKg).times(1000).div(grams).round(0, Big.roundDown).toNumber();
  return {
    rolls, filmUsedKg: sum("filmUsedKg"), lossKg, takenKg: sum("takenKg"),
    shoppers: { expected: input.totalPacks + lossPacks, actual: input.totalPacks, loss: lossPacks },
  };
}
```

- [ ] **Step 5: Run the tests to check they pass**

Run: `bun run test src/lib/production/film-rolls.test.ts`
Expected: PASS (5 tests).

- [ ] **Step 6: Commit**

```bash
git add src/lib/production/film-rolls.ts src/lib/production/film-rolls.test.ts
git commit -m "feat(production): work out film used, loss and stock out from typed rolls"
```

---

### Task 2: Taken-count rules for counted packaging

**Files:**
- Modify: `src/lib/production/material-use.ts` (replace `checkPiecesUse`, lines ~264-273)
- Test: `src/lib/production/material-use.test.ts` (the `"blocks pieces below needed..."` test and the imports)

**Interfaces:**
- Produces:
  - `checkTakenPieces(input: { name: string; needed: string; taken: string; reason?: string | null; note?: string | null }): string[]`
  - `piecesUse(needed: string, taken: string): { fromStock: string; loss: string; short: string }` (3-decimal strings; throws on a bad `taken`)
- Removes: `checkPiecesUse`. Callers are updated in Tasks 4 and 5. `shopperNumbers` and `SHOPPER_OVER_WARNING` stay for now and are removed in Task 5.

- [ ] **Step 1: Write the failing tests**

In `src/lib/production/material-use.test.ts`, change the import: replace `checkPiecesUse` with `checkTakenPieces, piecesUse`. Then replace the test `it("blocks pieces below needed and asks a reason above needed", ...)` with:

```ts
  it("asks for the count taken, a reason only above needed, and allows fewer than needed", () => {
    expect(checkTakenPieces({ name: "Cap 38mm", needed: "1080", taken: "" })).toEqual(["Cap 38mm: enter the count taken"]);
    expect(checkTakenPieces({ name: "Cap 38mm", needed: "1080", taken: "abc" })).toEqual(["Cap 38mm: enter the count taken as a number with up to 3 decimals"]);
    expect(checkTakenPieces({ name: "Cap 38mm", needed: "1080", taken: "1110" })).toEqual(["Pick a reason for extra Cap 38mm"]);
    expect(checkTakenPieces({ name: "Cap 38mm", needed: "1080", taken: "1110", reason: "broken" })).toEqual([]);
    expect(checkTakenPieces({ name: "Cap 38mm", needed: "1080", taken: "1080" })).toEqual([]);
    expect(checkTakenPieces({ name: "Cap 38mm", needed: "1080", taken: "1000" })).toEqual([]);
  });

  it("takes the larger of taken and needed from stock", () => {
    expect(piecesUse("1000", "1010")).toEqual({ fromStock: "1010.000", loss: "10.000", short: "0.000" });
    expect(piecesUse("1000", "990")).toEqual({ fromStock: "1000.000", loss: "0.000", short: "10.000" });
    expect(piecesUse("41", "41")).toEqual({ fromStock: "41.000", loss: "0.000", short: "0.000" });
  });
```

- [ ] **Step 2: Run the tests to check they fail**

Run: `bun run test src/lib/production/material-use.test.ts`
Expected: FAIL, `checkTakenPieces` is not exported.

- [ ] **Step 3: Implement**

In `src/lib/production/material-use.ts`, replace the whole `checkPiecesUse` function with:

```ts
// Counted packaging: the operator types the count taken for this packing.
// Above needed is loss and needs a reason. Below needed is allowed: the packs exist,
// so stock still gives the needed count. Nothing goes back to stock.
export function checkTakenPieces(input: { name: string; needed: string; taken: string; reason?: string | null; note?: string | null }) {
  if (!input.taken.trim()) return [`${input.name}: enter the count taken`];
  let taken: Big;
  try { taken = new Big(lotQuantity(input.taken)); } catch { return [`${input.name}: enter the count taken as a number with up to 3 decimals`]; }
  if (taken.gt(input.needed)) {
    const error = checkReason(PACKING_REASONS, input.reason, input.note, `extra ${input.name}`);
    return error ? [error] : [];
  }
  return [];
}

export function piecesUse(needed: string, taken: string) {
  const need = new Big(needed);
  const got = new Big(lotQuantity(taken, "Count taken"));
  const zero = new Big(0);
  return {
    fromStock: (got.gt(need) ? got : need).toFixed(3),
    loss: (got.gt(need) ? got.minus(need) : zero).toFixed(3),
    short: (need.gt(got) ? need.minus(got) : zero).toFixed(3),
  };
}
```

- [ ] **Step 4: Run the tests to check they pass**

Run: `bun run test src/lib/production/material-use.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

Typecheck will fail in the two callers until Tasks 4 and 5. That is expected, so commit only these files.

```bash
git add src/lib/production/material-use.ts src/lib/production/material-use.test.ts
git commit -m "feat(production): rules for counted packaging taken for a packing"
```

---

### Task 3: Schema for rolls and taken counts

**Files:**
- Modify: `src/db/schemas/production-schema.ts` (`packingMaterialUse` at ~line 613. Add the new table right after it)
- Generated: `src/db/migrations/0039_*.sql`, snapshot, journal (by `bun run db:generate` only)

**Interfaces:**
- Produces: `packingMaterialUse.takenQuantity` (nullable decimal 12,3) and `packingFilmRolls` table export with columns `id, receiptId, materialId, position, weightKg, packs, filmUsedKg, finished, lossKg, createdAt`. `src/db/index.ts` spreads `productionSchema`, so the new table is exported from `@/db` with no further change.

- [ ] **Step 1: Add the column**

In `packingMaterialUse`, right after the `usedQuantity` line, add:

```ts
  // Counted packaging only: the count the operator took. Null on older rows and on film.
  takenQuantity: decimal("taken_quantity", { precision: 12, scale: 3 }),
```

Also update the comment above the table to:

```ts
// Needed vs real use for every packaging material in one packing entry.
// Counted packaging: used is what left stock (the larger of taken and needed); extra is the loss.
// Film in KG: needed is the pack count, used is the KG out of stock, extra is the KG lost,
// and the shopper columns hold the same loss counted as packs. Rolls are in packing_film_rolls.
```

- [ ] **Step 2: Add the table**

Directly after the `packingMaterialUse` table definition, add:

```ts
// Each film roll put on the machine for one packing entry. Weight is typed by hand.
// A finished roll's leftover is loss. An unfinished roll has no loss.
export const packingFilmRolls = pgTable("packing_film_rolls", {
  id: text("id").primaryKey().$defaultFn(() => createId()),
  receiptId: text("receipt_id").notNull().references(() => batchPackingReceipts.id),
  materialId: text("material_id").notNull().references(() => packagingMaterials.id),
  position: integer("position").notNull(),
  weightKg: decimal("weight_kg", { precision: 12, scale: 3 }).notNull(),
  packs: integer("packs").notNull(),
  filmUsedKg: decimal("film_used_kg", { precision: 12, scale: 3 }).notNull(),
  finished: boolean("finished").notNull(),
  lossKg: decimal("loss_kg", { precision: 12, scale: 3 }).notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, t => ({ receiptRollIdx: uniqueIndex("packing_film_rolls_receipt_roll_idx").on(t.receiptId, t.materialId, t.position) }));
```

- [ ] **Step 3: Generate the migration**

Run: `bun run db:generate`
Expected: a new `src/db/migrations/0039_<name>.sql`. Open it and check that it only does `CREATE TABLE "packing_film_rolls"`, adds the two foreign keys and the unique index, and runs `ALTER TABLE "packing_material_use" ADD COLUMN "taken_quantity" numeric(12, 3)`. If it contains anything else (drops, renames), stop and report it. Do not edit it.

- [ ] **Step 4: Apply locally**

Run: `podman compose up -d && bun run db:migrate`
Expected: migration applies with no error.

- [ ] **Step 5: Commit**

```bash
git add src/db/schemas/production-schema.ts src/db/migrations
git commit -m "feat(db): store film rolls and taken counts for packing entries"
```

---

### Task 4: Post rolls and taken counts in batch packing

**Files:**
- Modify: `src/server-functions/manufacturing/packaging/batch-packing-core.server.ts`
- Test: `src/__tests__/integration/packing-actual-use.test.ts`, `src/__tests__/integration/actual-use-flow.test.ts`

**Interfaces:**
- Consumes: `filmRollInputSchema`, `MAX_FILM_ROLLS`, `filmRollUse` (Task 1). `checkTakenPieces`, `piecesUse` (Task 2). `packingFilmRolls` (Task 3).
- Produces: `packingMaterialUseSchema` lot-pick items are now `{ materialId, picks, taken?: string, rolls?: FilmRollInput[], reason?, note? }`. The old `used` field is gone. For counted packaging, a missing `taken` means "taken = needed" (keeps older API callers and seed helpers working; the form always sends it). For film, `rolls` is required.

- [ ] **Step 1: Write the failing integration tests**

In `src/__tests__/integration/packing-actual-use.test.ts`:

1. Add `packingFilmRolls` to the production-schema import.
2. Replace the first test (`"takes the typed shopper KG ..."`) with:

```ts
  it("takes film rolls from picked lots, with a finished roll's leftover as loss", () => fixture(async (tx, f) => {
    await tx.update(packagingMaterials).set({ measuredInKg: true, weightPerPack: "1.000", pricePerKg: "520", costPerUnit: "520" }).where(eq(packagingMaterials.id, f.primary.id));
    const shopperRef = { materialType: "packaging" as const, materialId: f.primary.id };
    await lockMaterialStock(tx, [f.warehouse.id], [shopperRef]);
    const shopperLot = await findOrCreateLot(tx, shopperRef, "520");
    await moveLotStock(tx, { ref: shopperRef, lotId: shopperLot.id, warehouseId: f.warehouse.id, delta: "5", sourceType: "purchase" });
    // The seeded 2-rupee lot would come first, so empty it: film now comes only from the KG lot.
    await moveLotStock(tx, { ref: shopperRef, lotId: f.packLot.id, warehouseId: f.warehouse.id, delta: "-10000", sourceType: "adjustment" });
    // 27 cartons × 40 = 1,080 packs of 1 g film.
    const lines = [{ recipeId: f.formats[0].id, fullCartons: 27, partialPacks: 0, loosePacks: 0 }];
    const carton = { materialId: f.master.id, picks: [{ lotId: f.cartonLot.id, quantity: "27" }] };
    const film = (rolls: { weightKg: string; finished: boolean; packs?: number }[], quantity: string) =>
      ({ materialId: f.primary.id, rolls, picks: [{ lotId: shopperLot.id, quantity }] });
    await expect(recordBatchPackingCore(tx, { ...f.input, lines, lotPicks: [{ materialId: f.primary.id, picks: [{ lotId: shopperLot.id, quantity: "1" }] }, carton] }, f.actor))
      .rejects.toThrow("add the film roll you put on the machine");
    await expect(recordBatchPackingCore(tx, { ...f.input, lines, lotPicks: [film([{ weightKg: "0.5", finished: true, packs: 900 }, { weightKg: "2", finished: false }], "0.68"), carton] }, f.actor))
      .rejects.toThrow("900 packs need 0.900 kg but the roll is 0.500 kg");

    // Roll 1: 1 kg, finished after 900 packs = 0.9 kg, so 0.1 kg loss. Roll 2: 2 kg, the last 180 packs = 0.18 kg.
    const result = await recordBatchPackingCore(tx, { ...f.input, lines, lotPicks: [film([{ weightKg: "1", finished: true, packs: 900 }, { weightKg: "2", finished: false }], "1.18"), carton] }, f.actor);
    const [use] = await tx.select().from(packingMaterialUse).where(and(eq(packingMaterialUse.receiptId, result.receiptId), eq(packingMaterialUse.materialId, f.primary.id)));
    expect([use.measuredInKg, use.neededQuantity, use.usedQuantity, use.extraQuantity, use.takenQuantity, use.totalCost, use.extraCost, use.expectedShoppers, use.actualShoppers, use.lossShoppers])
      .toEqual([true, "1080.000", "1.180", "0.100", null, "613.60", "52.00", 1180, 1080, 100]);
    const rolls = await tx.select().from(packingFilmRolls).where(eq(packingFilmRolls.receiptId, result.receiptId)).orderBy(packingFilmRolls.position);
    expect(rolls.map((roll) => [roll.position, roll.weightKg, roll.packs, roll.filmUsedKg, roll.finished, roll.lossKg]))
      .toEqual([[1, "1.000", 900, "0.900", true, "0.100"], [2, "2.000", 180, "0.180", false, "0.000"]]);
    const [allocation] = await tx.select().from(packagingAllocations).where(eq(packagingAllocations.packingReceiptId, result.receiptId));
    expect(allocation.totalPackagingCost).toBe("748.60"); // 613.60 film + 27 × 5 carton
  }));
```

3. Replace the second test (`"takes extra pieces with a reason and blocks fewer than needed"`) with:

```ts
  it("records the count taken: above needed is loss with a reason, below needed still takes the need", () => fixture(async (tx, f) => {
    const lines = [{ recipeId: f.formats[0].id, fullCartons: 2, partialPacks: 0, loosePacks: 0 }]; // 80 packs, 2 cartons
    const carton = { materialId: f.master.id, taken: "2", picks: [{ lotId: f.cartonLot.id, quantity: "2" }] };
    const pouch = (taken: string, quantity: string, reason?: "broken") => ({ materialId: f.primary.id, taken, ...(reason ? { reason } : {}), picks: [{ lotId: f.packLot.id, quantity }] });
    await expect(recordBatchPackingCore(tx, { ...f.input, lines, lotPicks: [pouch("83", "83"), carton] }, f.actor)).rejects.toThrow("Pick a reason for extra");
    await expect(recordBatchPackingCore(tx, { ...f.input, lines, lotPicks: [pouch("83", "80", "broken"), carton] }, f.actor)).rejects.toThrow("but 83 pcs is needed");
    const over = await recordBatchPackingCore(tx, { ...f.input, lines, lotPicks: [pouch("83", "83", "broken"), carton] }, f.actor);
    const [lost] = await tx.select().from(packingMaterialUse).where(and(eq(packingMaterialUse.receiptId, over.receiptId), eq(packingMaterialUse.materialId, f.primary.id)));
    expect([lost.neededQuantity, lost.takenQuantity, lost.usedQuantity, lost.extraQuantity, lost.extraCost, lost.reason]).toEqual(["80.000", "83.000", "83.000", "3.000", "6.00", "broken"]);

    const under = await recordBatchPackingCore(tx, { ...f.input, requestId: randomUUID(), lines, lotPicks: [pouch("78", "80"), carton] }, f.actor);
    const [short] = await tx.select().from(packingMaterialUse).where(and(eq(packingMaterialUse.receiptId, under.receiptId), eq(packingMaterialUse.materialId, f.primary.id)));
    expect([short.neededQuantity, short.takenQuantity, short.usedQuantity, short.extraQuantity, short.reason]).toEqual(["80.000", "78.000", "80.000", "0.000", null]);
  }));

  it("counts cartons from full and part-filled cartons, and asks none for loose-only packs", () => fixture(async (tx, f) => {
    // 250 g format: 2 full cartons × 40 + 1 part carton of 10 + 30 loose = 120 packs in 3 cartons.
    // 1 kg format: loose only, no carton. 5 packs.
    const lines = [
      { recipeId: f.formats[0].id, fullCartons: 2, partialPacks: 10, loosePacks: 30 },
      { recipeId: f.formats[3].id, fullCartons: 0, partialPacks: 0, loosePacks: 5 },
    ];
    const result = await recordBatchPackingCore(tx, { ...f.input, lines, lotPicks: [
      { materialId: f.primary.id, taken: "125", picks: [{ lotId: f.packLot.id, quantity: "125" }] },
      { materialId: f.master.id, taken: "4", reason: "torn", picks: [{ lotId: f.cartonLot.id, quantity: "4" }] },
    ] }, f.actor);
    const use = await tx.select().from(packingMaterialUse).where(eq(packingMaterialUse.receiptId, result.receiptId));
    const carton = use.find((row) => row.materialId === f.master.id)!;
    const pouch = use.find((row) => row.materialId === f.primary.id)!;
    expect([carton.neededQuantity, carton.takenQuantity, carton.extraQuantity, carton.reason]).toEqual(["3.000", "4.000", "1.000", "torn"]);
    expect([pouch.neededQuantity, pouch.extraQuantity]).toEqual(["125.000", "0.000"]);
  }));
```

Add `import { randomUUID } from "node:crypto";` at the top of the file.

In `src/__tests__/integration/actual-use-flow.test.ts`, change the three packing lot picks (around lines 124-126) to:

```ts
        { materialId: f.shopper.id, rolls: [{ weightKg: "1.2", finished: true }], picks: [{ lotId: f.lots.shopper.id, quantity: "1.2" }] },
        { materialId: f.cap.id, taken: "1110", reason: "broken", picks: [{ lotId: f.lots.cap.id, quantity: "1110" }] },
        { materialId: f.carton.id, taken: "45", picks: [{ lotId: f.lots.carton.id, quantity: "45" }] },
```

The expected numbers in that test stay the same. One finished 1.2 kg roll over 1,080 packs of 1 g gives 0.12 kg loss = 120 lost packs, expected 1,200, cost 624.

- [ ] **Step 2: Run the tests to check they fail**

Make sure a test DB exists: the local Podman Postgres on port 5433 with a separate test database, migrated with `bun run db:migrate:test` using that URL.

Run: `TEST_DATABASE_URL=$TEST_URL DATABASE_URL=$TEST_URL bun run test src/__tests__/integration/packing-actual-use.test.ts src/__tests__/integration/actual-use-flow.test.ts`
Expected: FAIL (`rolls` and `taken` are stripped by the old schema, and `packingFilmRolls` rows are missing).
If no test database is available, these suites skip. Say so in the task report and rely on Step 5's typecheck and unit tests.

- [ ] **Step 3: Change the input schema**

In `batch-packing-core.server.ts`:

Replace the imports from `@/lib/production/material-use` with:

```ts
import { PACKING_REASONS, POWDER_LOSS_REASONS, checkReason, checkTakenPieces, piecesUse, reasonCodes } from "@/lib/production/material-use";
import { MAX_FILM_ROLLS, filmRollInputSchema, filmRollUse } from "@/lib/production/film-rolls";
```

Add `packingFilmRolls` to the `@/db/schemas/production-schema` import.

Replace `packingMaterialUseSchema` with:

```ts
// Counted packaging: taken is the count the operator took (missing means taken = needed).
// Film in KG: the rolls put on the machine, each weighed by hand.
export const packingMaterialUseSchema = materialLotPicksSchema.extend({
  taken: z.string().trim().regex(/^\d+(?:\.\d{1,3})?$/, "Use a number with up to 3 decimals").optional(),
  rolls: z.array(filmRollInputSchema).max(MAX_FILM_ROLLS).optional(),
  reason: z.enum(reasonCodes(PACKING_REASONS)).optional(),
  note: z.string().trim().max(500).optional(),
});
```

- [ ] **Step 4: Change the per-material posting**

Before the `for (const [materialId, need] of ...)` loop, next to `useRows`, add:

```ts
  const rollRows: Omit<typeof packingFilmRolls.$inferInsert, "receiptId">[] = [];
```

Inside the loop, replace everything from `let used: string;` up to and including the `useRows.push({...});` statement with:

```ts
    let used: string;
    let extra: Big;
    let taken: string | null = null;
    let film: ReturnType<typeof filmRollUse> | null = null;
    if (material.measuredInKg) {
      // Film: a finished roll comes out whole and its leftover is loss. An unfinished roll gives only what its packs used.
      film = filmRollUse({ name: material.name, rolls: chosen.rolls ?? [], totalPacks: need.total.toNumber(), gramsPerPack: material.weightPerPack });
      used = film.takenKg;
      extra = new Big(film.lossKg);
    } else {
      // Counted: above needed is loss. Below needed still takes the needed count, because the packs exist.
      const typed = chosen.taken ?? needed;
      const errors = checkTakenPieces({ name: material.name, needed, taken: typed, reason: chosen.reason, note: chosen.note });
      if (errors.length) throw new Error(errors.join("; "));
      const pieces = piecesUse(needed, typed);
      taken = new Big(typed).toFixed(3);
      used = pieces.fromStock;
      extra = new Big(pieces.loss);
    }
    const picked = await takeLotPicks(tx, { warehouseId: run.warehouseId, ref: { materialType: "packaging", materialId }, name: material.name, unit, required: used, picks: chosen.picks, sourceType: "packing", sourceId: data.requestId, oldestFirst: true });
    const totalCost = picked.reduce((sum, lot) => sum.plus(lot.totalCost), new Big(0));
    // Cost of the loss: lost film KG or extra pieces, as a share of what left stock.
    const extraCost = extra.gt(0) ? totalCost.times(extra).div(used).round(2) : new Big(0);
    const lossReason = !film && extra.gt(0);
    useRows.push({ materialId, measuredInKg: material.measuredInKg, neededQuantity: needed, usedQuantity: used, takenQuantity: taken, extraQuantity: extra.toFixed(3), extraCost: extraCost.toFixed(2), totalCost: totalCost.toFixed(2),
      reason: lossReason ? chosen.reason! : null, note: lossReason ? chosen.note || null : null,
      shopperWeightGrams: film ? new Big(material.weightPerPack!).toFixed(3) : null, expectedShoppers: film?.shoppers.expected ?? null, actualShoppers: film?.shoppers.actual ?? null, lossShoppers: film?.shoppers.loss ?? null });
    if (film) rollRows.push(...film.rolls.map(roll => ({ materialId, position: roll.position, weightKg: roll.weightKg, packs: roll.packs, filmUsedKg: roll.filmUsedKg, finished: roll.finished, lossKg: roll.lossKg })));
```

The rest of the loop (the per-lot share split) stays unchanged.

Right after `if (useRows.length) await tx.insert(packingMaterialUse)...`, add:

```ts
  if (rollRows.length) await tx.insert(packingFilmRolls).values(rollRows.map(row => ({ ...row, receiptId: receipt.id })));
```

Remove the now unused `shopperNumbers` and `checkPiecesUse` references (they are no longer imported).

- [ ] **Step 5: Run the tests**

Run: `TEST_DATABASE_URL=$TEST_URL DATABASE_URL=$TEST_URL bun run test src/__tests__/integration/packing-actual-use.test.ts src/__tests__/integration/actual-use-flow.test.ts src/__tests__/integration/batch-packing.test.ts src/__tests__/integration/production-loss.test.ts`
Expected: PASS (or skipped with no test DB; then state it).
Run: `bun run test src/lib/production`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/server-functions/manufacturing/packaging/batch-packing-core.server.ts src/__tests__/integration/packing-actual-use.test.ts src/__tests__/integration/actual-use-flow.test.ts
git commit -m "feat(production): post film rolls and taken counts when packing a batch"
```

---

### Task 5: Packing form, taken counts and the film rolls editor

**Files:**
- Modify: `src/components/packaging/packing-draft.ts`
- Create: `src/components/packaging/film-rolls-editor.tsx`
- Modify: `src/components/packaging/material-use-row.tsx` (full rewrite below)
- Modify: `src/components/packaging/batch-packing-form.tsx` (imports at ~line 42, the `needed` list ~265-307, submission ~331-341, materials card ~639-684)
- Modify: `src/lib/production/material-use.ts` (remove `shopperNumbers`, `SHOPPER_OVER_WARNING`) and `src/lib/production/material-use.test.ts` (remove their two tests and imports)
- Test: `src/__tests__/packing-material-use.behavior.test.tsx` (rewrite), `src/__tests__/batch-packing-form.behavior.test.tsx` (update)

**Interfaces:**
- Consumes: `filmRollUse`, `filmRollInputSchema`, `FilmRollInput` (Task 1). `checkTakenPieces`, `piecesUse` (Task 2). The server lot-pick shape from Task 4: `{ materialId, picks, taken?, rolls?, reason?, note? }`.
- Produces:
  - `packing-draft.ts`: `type FilmRollDraft = { weightKg: string; finished: boolean; packs: string }`, `emptyFilmRoll(): FilmRollDraft`, `rollsInput(rolls: FilmRollDraft[]): FilmRollInput[]`
  - `material-use-row.tsx`: `type MaterialUseDraft = { taken: string; reason: string; note: string; rolls: FilmRollDraft[] }`, `emptyMaterialUse()`, `stockOutFor(input)`, `materialUseErrors(input)`, `packsWeightKg(packs, grams)` (unchanged), `MaterialUseRow`
  - `film-rolls-editor.tsx`: `FilmRollsEditor({ name, rolls, totalPacks, gramsPerPack, disabled, onChange })`

- [ ] **Step 1: Write the failing behaviour tests for the row**

Replace `src/__tests__/packing-material-use.behavior.test.tsx` with:

```tsx
import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { MaterialUseRow, materialUseErrors, stockOutFor, type MaterialUseDraft } from "@/components/packaging/material-use-row";

function Row(props: { measuredInKg: boolean; needed: string; name: string; grams?: string }) {
  const [value, setValue] = useState<MaterialUseDraft | undefined>();
  return <MaterialUseRow {...props} unit={props.measuredInKg ? "kg" : "pcs"} gramsPerShopper={props.grams ?? "5"} value={value} onChange={setValue} disabled={false} />;
}
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe("counted packaging taken", () => {
  it("starts blank, asks a reason only above needed, and shows the loss", () => {
    render(<Row measuredInKg={false} needed="1000" name="Bottle" />);
    const input = screen.getByLabelText("Bottle taken (pcs)") as HTMLInputElement;
    expect(input.value).toBe("");
    expect(materialUseErrors({ name: "Bottle", measuredInKg: false, needed: "1000", gramsPerShopper: null, value: undefined })).toEqual(["Bottle: enter the count taken"]);
    type("Bottle taken (pcs)", "1010");
    expect(screen.getByText("Loss 10 pcs")).toBeTruthy();
    expect(screen.getByLabelText("Reason for extra Bottle")).toBeTruthy();
  });

  it("allows fewer than needed and says stock takes the needed count", () => {
    render(<Row measuredInKg={false} needed="1000" name="Bottle" />);
    type("Bottle taken (pcs)", "990");
    expect(screen.getByText("Fewer taken than needed. Stock will take the 1,000 pcs the packs used.")).toBeTruthy();
    expect(screen.queryByLabelText("Reason for extra Bottle")).toBeNull();
  });

  it("makes lots add up to the larger of taken and needed", () => {
    const value = (taken: string) => ({ taken, reason: "", note: "", rolls: [] });
    const row = { name: "Bottle", measuredInKg: false, needed: "1000", gramsPerShopper: null };
    expect(stockOutFor({ ...row, value: value("1010") })).toBe("1010");
    expect(stockOutFor({ ...row, value: value("990") })).toBe("1000");
    expect(stockOutFor({ ...row, value: undefined })).toBe("");
  });
});

describe("film rolls", () => {
  it("shows the total weight of the packs", () => {
    render(<Row measuredInKg needed="1000" name="Film" />);
    expect(screen.getByText("1,000 packs × 5 g = 5.000 kg")).toBeTruthy();
  });

  it("one roll not finished: film used, the rest left on the roll, no loss", () => {
    render(<Row measuredInKg needed="1000" name="Film" />);
    type("Film roll 1 weight (kg)", "30");
    expect(screen.getByText("1,000 packs (the rest)")).toBeTruthy();
    expect(screen.getByText("Film used 5.000 kg · 25.000 kg left on the roll, not loss")).toBeTruthy();
    expect(screen.getByText("From stock 5.000 kg · Loss 0.000 kg")).toBeTruthy();
  });

  it("finish a roll, add the next, and the finished roll's leftover is loss", () => {
    render(<Row measuredInKg needed="6000" name="Film" />);
    type("Film roll 1 weight (kg)", "30");
    fireEvent.click(screen.getByRole("button", { name: "Finish Film roll 1" }));
    type("Film roll 1 packs", "5800");
    type("Film roll 2 weight (kg)", "20");
    expect(screen.getByText("Film in packs 29.000 kg · Loss 1.000 kg")).toBeTruthy();
    expect(screen.getByText("200 packs (the rest)")).toBeTruthy();
    expect(screen.getByText("From stock 31.000 kg · Loss 1.000 kg")).toBeTruthy();
  });

  it("removing the empty next roll leaves the finished roll last, with the rest of the packs", () => {
    render(<Row measuredInKg needed="5800" name="Film" />);
    type("Film roll 1 weight (kg)", "30");
    fireEvent.click(screen.getByRole("button", { name: "Finish Film roll 1" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove Film roll 2" }));
    expect(screen.getByText("5,800 packs (the rest)")).toBeTruthy();
    expect(screen.getByText("From stock 30.000 kg · Loss 1.000 kg")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Undo finish Film roll 1" }));
    expect(screen.getByText("From stock 29.000 kg · Loss 0.000 kg")).toBeTruthy();
  });

  it("shows the error when a roll is too light for its packs", () => {
    render(<Row measuredInKg needed="1000" name="Film" />);
    type("Film roll 1 weight (kg)", "4");
    expect(screen.getByText("Film roll 1: 1,000 packs need 5.000 kg but the roll is 4.000 kg. Check the roll weight or the pack counts.")).toBeTruthy();
  });

  it("is not shown for counted packaging", () => {
    render(<Row measuredInKg={false} needed="500" name="Cap" />);
    expect(screen.queryByText("Total weight of the packs")).toBeNull();
    expect(screen.queryByLabelText("Cap roll 1 weight (kg)")).toBeNull();
  });
});
```

- [ ] **Step 2: Run them to check they fail**

Run: `bun run test src/__tests__/packing-material-use.behavior.test.tsx`
Expected: FAIL (`stockOutFor` not exported, no taken input).

- [ ] **Step 3: Draft shape**

In `src/components/packaging/packing-draft.ts`:

Add an import: `import { filmRollInputSchema, type FilmRollInput } from "@/lib/production/film-rolls";`

Add, above `packingSubmissionSchema`:

```ts
const filmRollDraftSchema = z.object({ weightKg: z.string(), finished: z.boolean(), packs: z.string() });
export type FilmRollDraft = z.infer<typeof filmRollDraftSchema>;
export const emptyFilmRoll = (): FilmRollDraft => ({ weightKg: "", finished: false, packs: "" });

// Typed rolls as the server reads them. Packs are kept only when they are a whole number.
export function rollsInput(rolls: FilmRollDraft[]): FilmRollInput[] {
  return rolls.map((roll) => ({
    weightKg: roll.weightKg.trim(),
    finished: roll.finished,
    ...(/^\d+$/.test(roll.packs.trim()) && Number.isSafeInteger(Number(roll.packs)) ? { packs: Number(roll.packs) } : {}),
  }));
}
```

In `packingSubmissionSchema`, replace the lot-pick `.extend({...})` with:

```ts
      materialLotPicksSchema.extend({
        taken: z.string().optional(),
        rolls: z.array(filmRollInputSchema).optional(),
        reason: z.enum(reasonCodes(PACKING_REASONS)).optional(),
        note: z.string().optional(),
      }),
```

In `packingDraftSchema`, replace the `materialUse` field with:

```ts
  // Older drafts saved "used". It is dropped, and the operator types the count again.
  materialUse: z
    .record(z.string(), z.object({
      taken: z.string().default(""),
      reason: z.string().default(""),
      note: z.string().default(""),
      rolls: z.array(filmRollDraftSchema).default([]),
    }))
    .default({}),
```

- [ ] **Step 4: The film rolls editor**

Create `src/components/packaging/film-rolls-editor.tsx`:

```tsx
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { filmRollUse } from "@/lib/production/film-rolls";
import { emptyFilmRoll, rollsInput, type FilmRollDraft } from "./packing-draft";

const count = (value: number) => value.toLocaleString("en-US");

type Props = { name: string; rolls: FilmRollDraft[]; totalPacks: number; gramsPerPack: string | null; disabled: boolean; onChange: (rolls: FilmRollDraft[]) => void };

// Each roll the operator put on the machine. "Finish roll" adds the next roll.
// The last roll gets the rest of the packs. A finished roll's leftover is loss.
export function FilmRollsEditor({ name, rolls: saved, totalPacks, gramsPerPack, disabled, onChange }: Props) {
  const rolls = saved.length ? saved : [emptyFilmRoll()];
  let result: ReturnType<typeof filmRollUse> | null = null;
  let error = "";
  try { result = filmRollUse({ name, rolls: rollsInput(rolls), totalPacks, gramsPerPack }); }
  catch (caught) { error = caught instanceof Error ? caught.message : "Check the rolls"; }
  const typed = rolls.some((roll) => roll.weightKg.trim() !== "");
  const change = (index: number, patch: Partial<FilmRollDraft>) => onChange(rolls.map((roll, at) => (at === index ? { ...roll, ...patch } : roll)));
  const finish = (index: number) => onChange([...rolls.map((roll, at) => (at === index ? { ...roll, finished: true } : roll)), emptyFilmRoll()]);
  const remove = (index: number) => onChange(rolls.filter((_, at) => at !== index));
  const packsLeft = totalPacks - rolls.slice(0, -1).reduce((sum, roll) => sum + (Number(roll.packs) || 0), 0);

  return (
    <div className="flex flex-col gap-3">
      {rolls.map((roll, index) => {
        const label = `${name} roll ${index + 1}`;
        const last = index === rolls.length - 1;
        const row = result?.rolls[index];
        return (
          <div key={index} className="flex flex-col gap-2 rounded-md border p-3">
            <div className="flex flex-wrap items-center gap-3">
              <span className="min-w-16 font-medium">{`Roll ${index + 1}`}</span>
              <Input aria-label={`${label} weight (kg)`} inputMode="decimal" className="w-28" placeholder="Weight" disabled={disabled}
                value={roll.weightKg} onChange={(event) => change(index, { weightKg: event.target.value })} />
              <span className="text-sm">kg</span>
              {last ? (
                <span className="text-sm text-muted-foreground">{`${count(Math.max(packsLeft, 0))} packs (the rest)`}</span>
              ) : (
                <>
                  <Input aria-label={`${label} packs`} inputMode="numeric" className="w-28" placeholder="Packs" disabled={disabled}
                    value={roll.packs} onChange={(event) => change(index, { packs: event.target.value })} />
                  <span className="text-sm">packs from this roll</span>
                </>
              )}
              {last && !roll.finished && (
                <Button type="button" variant="outline" size="sm" aria-label={`Finish ${label}`} disabled={disabled} onClick={() => finish(index)}>Finish roll</Button>
              )}
              {last && roll.finished && (
                <Button type="button" variant="ghost" size="sm" aria-label={`Undo finish ${label}`} disabled={disabled} onClick={() => change(index, { finished: false, packs: "" })}>Undo finish</Button>
              )}
              {last && index > 0 && (
                <Button type="button" variant="ghost" size="sm" aria-label={`Remove ${label}`} disabled={disabled} onClick={() => remove(index)}>Remove</Button>
              )}
            </div>
            {row && (
              <p className="text-sm text-muted-foreground">
                {row.finished
                  ? `Film in packs ${row.filmUsedKg} kg · Loss ${row.lossKg} kg`
                  : `Film used ${row.filmUsedKg} kg · ${row.leftKg} kg left on the roll, not loss`}
              </p>
            )}
          </div>
        );
      })}
      {result && (
        <p className="text-sm font-medium">{`From stock ${result.takenKg} kg · Loss ${result.lossKg} kg`}</p>
      )}
      {!result && typed && <p className="text-sm text-destructive">{error}</p>}
    </div>
  );
}
```

- [ ] **Step 5: Rewrite the material row**

Replace `src/components/packaging/material-use-row.tsx` with:

```tsx
import Big from "big.js";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { PACKING_REASONS, checkTakenPieces, piecesUse } from "@/lib/production/material-use";
import { filmRollUse } from "@/lib/production/film-rolls";
import { FilmRollsEditor } from "./film-rolls-editor";
import { rollsInput, type FilmRollDraft } from "./packing-draft";

export type MaterialUseDraft = { taken: string; reason: string; note: string; rolls: FilmRollDraft[] };
export const emptyMaterialUse = (): MaterialUseDraft => ({ taken: "", reason: "", note: "", rolls: [] });
type RowInput = { name: string; measuredInKg: boolean; needed: string; gramsPerShopper: string | null; value: MaterialUseDraft | undefined };

const count = (value: number) => value.toLocaleString("en-US");

function filmFor(input: RowInput) {
  return filmRollUse({ name: input.name, rolls: rollsInput(input.value?.rolls ?? []), totalPacks: Number(input.needed), gramsPerPack: input.gramsPerShopper });
}

// What the lot picks must add up to: the film the rolls gave, or the larger of taken and needed.
// Blank until the operator has typed enough to know.
export function stockOutFor(input: RowInput) {
  try {
    if (input.measuredInKg) return new Big(filmFor(input).takenKg).toString();
    if (!input.value?.taken.trim()) return "";
    return new Big(piecesUse(input.needed, input.value.taken).fromStock).toString();
  } catch {
    return "";
  }
}

export function materialUseErrors(input: RowInput) {
  if (input.measuredInKg) {
    try { filmFor(input); return []; }
    catch (caught) { return [caught instanceof Error ? caught.message : `${input.name}: check the rolls`]; }
  }
  return checkTakenPieces({ name: input.name, needed: input.needed, taken: input.value?.taken ?? "", reason: input.value?.reason, note: input.value?.note });
}

// Packs times grams of one pack, as KG. Null until both are known.
export function packsWeightKg(packs: string, gramsPerShopper: string | null) {
  try {
    const grams = new Big(gramsPerShopper || 0);
    const packCount = new Big(packs || 0);
    if (grams.lte(0) || packCount.lte(0)) return null;
    return packCount.times(grams).div(1000).toFixed(3);
  } catch {
    return null;
  }
}

export function MaterialUseRow({ name, unit, measuredInKg, needed, gramsPerShopper, value, onChange, disabled }: RowInput & { unit: string; onChange: (value: MaterialUseDraft) => void; disabled: boolean }) {
  const current = value ?? emptyMaterialUse();
  const packsKg = measuredInKg ? packsWeightKg(needed, gramsPerShopper) : null;
  let pieces: ReturnType<typeof piecesUse> | null = null;
  if (!measuredInKg && current.taken.trim()) { try { pieces = piecesUse(needed, current.taken); } catch { pieces = null; } }
  const lost = !!pieces && new Big(pieces.loss).gt(0);
  const errors = measuredInKg ? [] : materialUseErrors({ name, measuredInKg, needed, gramsPerShopper, value });
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-3">
        <span className="min-w-40 font-medium">{measuredInKg ? `${name} (KG)` : name}</span>
        <span className="text-sm text-muted-foreground">{`Needed ${count(Number(needed))}${measuredInKg ? " packs" : ""}`}</span>
        {!measuredInKg && (
          <>
            <Input aria-label={`${name} taken (${unit})`} data-needed={new Big(needed).toString()} inputMode="decimal" className="w-32" disabled={disabled}
              placeholder="Count taken" value={current.taken} onChange={(event) => onChange({ ...current, taken: event.target.value })} />
            <span className="text-sm">{unit}</span>
          </>
        )}
      </div>
      {packsKg && (
        <div className="rounded-md border bg-muted/40 px-3 py-2">
          <p className="text-xs text-muted-foreground">Total weight of the packs</p>
          <p className="text-lg font-semibold tabular-nums">{`${count(Number(needed))} packs × ${new Big(gramsPerShopper!).toString()} g = ${packsKg} kg`}</p>
        </div>
      )}
      {measuredInKg && (
        <FilmRollsEditor name={name} rolls={current.rolls} totalPacks={Number(needed)} gramsPerPack={gramsPerShopper} disabled={disabled}
          onChange={(rolls) => onChange({ ...current, rolls })} />
      )}
      {lost && <p className="text-sm text-muted-foreground">{`Loss ${count(Number(pieces!.loss))} ${unit}`}</p>}
      {pieces && new Big(pieces.short).gt(0) && (
        <p className="text-sm text-amber-600">{`Fewer taken than needed. Stock will take the ${count(Number(needed))} ${unit} the packs used.`}</p>
      )}
      {lost && (
        <div className="flex flex-wrap gap-3">
          <NativeSelect aria-label={`Reason for extra ${name}`} value={current.reason} disabled={disabled} onChange={(event) => onChange({ ...current, reason: event.target.value })}>
            <NativeSelectOption value="">Pick a reason</NativeSelectOption>
            {PACKING_REASONS.map((reason) => <NativeSelectOption key={reason.code} value={reason.code}>{reason.label}</NativeSelectOption>)}
          </NativeSelect>
          <Input aria-label={`Note for extra ${name}`} placeholder={current.reason === "other" ? "Note (required)" : "Note (optional)"} maxLength={500} disabled={disabled}
            value={current.note} onChange={(event) => onChange({ ...current, note: event.target.value })} className="flex-1" />
        </div>
      )}
      {errors.length > 0 && current.taken !== "" && errors.map((error) => <p key={error} className="text-sm text-destructive">{error}</p>)}
    </div>
  );
}
```

- [ ] **Step 6: Run the row tests**

Run: `bun run test src/__tests__/packing-material-use.behavior.test.tsx`
Expected: PASS.

- [ ] **Step 7: Wire the form**

In `src/components/packaging/batch-packing-form.tsx`:

Replace the `./material-use-row` import with:

```ts
import { MaterialUseRow, materialUseErrors, stockOutFor, type MaterialUseDraft } from "./material-use-row";
```

and add `rollsInput` to the `./packing-draft` import list.

In the `needed` list, replace `used: usedFor({ measuredInKg, needed: required, value: use }),` with:

```ts
      used: stockOutFor({ name: material?.name ?? "Packaging material", measuredInKg, needed: required, gramsPerShopper: material?.weightPerPack ?? null, value: use }),
```

Replace `setMaterialUse` with:

```ts
  // A new count or new rolls change what leaves stock, so the picker pre-fills again.
  const setMaterialUse = (materialId: string, value: MaterialUseDraft) =>
    setDraft((current) => {
      if (!current) return current;
      const old = current.materialUse[materialId];
      const changed = old?.taken !== value.taken || JSON.stringify(old?.rolls ?? []) !== JSON.stringify(value.rolls);
      const { [materialId]: _old, ...otherPicks } = current.lotPicks;
      return {
        ...current,
        materialUse: { ...current.materialUse, [materialId]: value },
        lotPicks: changed ? otherPicks : current.lotPicks,
      };
    });
```

In `confirm()`, replace the `lotPicks: needed.map((item) => ({ ... })),` block with:

```ts
      lotPicks: needed.map((item) => ({
        materialId: item.materialId,
        picks: item.picks.filter((pick) => pick.quantity !== ""),
        ...(item.measuredInKg
          ? { rolls: rollsInput(item.use?.rolls ?? []) }
          : { taken: item.use?.taken.trim() ?? "" }),
        ...(item.use?.reason
          ? { reason: item.use.reason as (typeof PACKING_REASONS)[number]["code"] }
          : {}),
        ...(item.use?.note.trim() ? { note: item.use.note.trim() } : {}),
      })),
```

In the "Materials used" card, change the description to `Count what was taken for this packing, add each film roll, and pick the price lot it came from.` Then replace:

```tsx
                        {item.used === "" ? (
                          <p className="text-sm text-muted-foreground">Enter the KG used to pick lots</p>
```

with:

```tsx
                        {item.used === "" ? (
                          <p className="text-sm text-muted-foreground">
                            {item.measuredInKg ? "Enter the roll weights to pick lots" : "Enter the count taken to pick lots"}
                          </p>
```

- [ ] **Step 8: Update the form behaviour tests**

In `src/__tests__/batch-packing-form.behavior.test.tsx`:

Add this helper after `count(...)`:

```ts
// Counted packaging has no pre-fill: type the count taken, equal to what is needed.
function takeAsNeeded() {
  for (const input of screen.queryAllByLabelText(/ taken \(pcs\)$/)) {
    fireEvent.change(input, { target: { value: input.getAttribute("data-needed") } });
  }
}
```

Then:
- In `"records the complete 500kg split..."`, add `takeAsNeeded();` right before `fireEvent.click(screen.getByRole("button", { name: "Review packing" }));`.
- In `"asks for carton lots and blocks review until they add up"`, add `takeAsNeeded();` right after `count("Rs.100: Full cartons", "2");`. In its final `expect(...lotPicks)`, change `used: "80"` to `taken: "80"` and `used: "2"` to `taken: "2"`.
- In `"preserves the exact payload..."`, `"checks the saved request..."` and `"refreshes inventory caches..."`, add `takeAsNeeded();` right after `count("Rs.300: Loose packs", "100");`.
- Add this test at the end of the `describe` block:

```ts
  it("blocks review until the count taken is typed, and sends it", async () => {
    mount();
    await add("300");
    count("Rs.300: Loose packs", "100");
    const review = screen.getByRole("button", { name: "Review packing" }) as HTMLButtonElement;
    expect(review.disabled).toBe(true);
    expect(screen.getByText("Enter the count taken to pick lots")).toBeTruthy();
    count("Pouch taken (pcs)", "103");
    expect(screen.getByText("Loss 3 pcs")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Reason for extra Pouch"), { target: { value: "torn" } });
    expect(review.disabled).toBe(false);
    fireEvent.click(review);
    fireEvent.click(screen.getByRole("button", { name: "Confirm & add to finished goods" }));
    await screen.findByText("Packing saved");
    expect(mocks.record.mock.calls[0][0].data.lotPicks).toEqual([
      { materialId: "pouch", picks: [{ lotId: "pouch-a", quantity: "103.000" }], taken: "103", reason: "torn" },
    ]);
  });
```

If the pre-filled pick quantity string in that last expectation differs (the `LotPicker` formats it), match the format the `"asks for carton lots"` test already shows for the pouch (`"80.000"` style). Do not change `LotPicker`.

- [ ] **Step 9: Remove the dead shopper helpers**

In `src/lib/production/material-use.ts`, delete `SHOPPER_OVER_WARNING` and `shopperNumbers`. In `src/lib/production/material-use.test.ts`, remove `shopperNumbers` from the import and delete the tests `"works out shoppers from KG"` and `"loss is always expected minus actual"`. Then run `grep -rn "shopperNumbers\|SHOPPER_OVER_WARNING\|checkPiecesUse\|usedFor" src` and expect no hits.

- [ ] **Step 10: Run tests and typecheck**

Run: `bun run test src/__tests__/packing-material-use.behavior.test.tsx src/__tests__/batch-packing-form.behavior.test.tsx src/lib/production`
Expected: PASS.
Run: `bun run typecheck`
Expected: no errors.

- [ ] **Step 11: Commit**

```bash
git add src/components/packaging src/lib/production/material-use.ts src/lib/production/material-use.test.ts src/__tests__/packing-material-use.behavior.test.tsx src/__tests__/batch-packing-form.behavior.test.tsx
git commit -m "feat(packaging): type film rolls and counts taken when packing a batch"
```

---

### Task 6: Show saved rolls on recorded packing

**Files:**
- Modify: `src/server-functions/manufacturing/packaging/get-batch-packing-context-fn.ts`
- Modify: `src/components/packaging/batch-packing-form.tsx` (the "Recorded packing" card, ~line 1000)
- Test: `src/__tests__/batch-packing-form.behavior.test.tsx`

**Interfaces:**
- Consumes: `packingFilmRolls` (Task 3).
- Produces: each receipt in the context gains `filmRolls: { material: string; position: number; weightKg: string; packs: number; filmUsedKg: string; finished: boolean; lossKg: string }[]`.

- [ ] **Step 1: Write the failing test**

Add to `src/__tests__/batch-packing-form.behavior.test.tsx`:

```ts
  it("shows each saved film roll with its loss", async () => {
    mocks.context.mockResolvedValue({
      ...context(),
      receipts: [{
        id: "receipt-1", requestId: "saved-1", recordedAt: "2026-11-07T08:00:00Z",
        totalPacks: 6000, bulkConsumed: "300.000", lossBulk: "0.000", costs: null,
        lines: [{ name: "Rs.100", fullCartons: 150, partialPacks: 0, loosePacks: 0, actualBulk: "300.000", costs: null }],
        filmRolls: [
          { material: "Film", position: 1, weightKg: "30.000", packs: 5800, filmUsedKg: "29.000", finished: true, lossKg: "1.000" },
          { material: "Film", position: 2, weightKg: "20.000", packs: 200, filmUsedKg: "1.000", finished: false, lossKg: "0.000" },
        ],
      }],
    });
    mount();
    const recorded = await screen.findByRole("region", { name: "Recorded packing" });
    expect(within(recorded).getByText("Film roll 1: 30.000 kg · 5,800 packs · finished · loss 1.000 kg")).toBeTruthy();
    expect(within(recorded).getByText("Film roll 2: 20.000 kg · 200 packs · used 1.000 kg")).toBeTruthy();
  });
```

- [ ] **Step 2: Run it to check it fails**

Run: `bun run test src/__tests__/batch-packing-form.behavior.test.tsx -t "saved film roll"`
Expected: FAIL (text not found).

- [ ] **Step 3: Return rolls from the server**

In `get-batch-packing-context-fn.ts`, add `packingFilmRolls` to the production-schema import and `asc` to the drizzle import. After `const allocations = ...`, add:

```ts
    const rolls = receipts.length ? await tx.select({
      receiptId: packingFilmRolls.receiptId, material: packagingMaterials.name, position: packingFilmRolls.position,
      weightKg: packingFilmRolls.weightKg, packs: packingFilmRolls.packs, filmUsedKg: packingFilmRolls.filmUsedKg,
      finished: packingFilmRolls.finished, lossKg: packingFilmRolls.lossKg,
    }).from(packingFilmRolls)
      .innerJoin(packagingMaterials, eq(packagingMaterials.id, packingFilmRolls.materialId))
      .where(inArray(packingFilmRolls.receiptId, receipts.map(receipt => receipt.id)))
      .orderBy(asc(packagingMaterials.name), asc(packingFilmRolls.position)) : [];
```

In the receipt mapping object, after `lossBulk: receipt.lossBulk,`, add:

```ts
          filmRolls: rolls.filter(roll => roll.receiptId === receipt.id).map(({ receiptId: _receiptId, ...roll }) => roll),
```

- [ ] **Step 4: Show them**

In `batch-packing-form.tsx`, inside the recorded receipt `<CardContent>`, right after the closing `</ul>` of `receipt.lines`, add:

```tsx
                {receipt.filmRolls?.length > 0 && (
                  <ul className="flex flex-col gap-1 text-sm text-muted-foreground">
                    {receipt.filmRolls.map((roll) => (
                      <li key={`${roll.material}-${roll.position}`} className="tabular-nums">
                        {`${roll.material} roll ${roll.position}: ${roll.weightKg} kg · ${roll.packs.toLocaleString("en-US")} packs · `}
                        {roll.finished ? `finished · loss ${roll.lossKg} kg` : `used ${roll.filmUsedKg} kg`}
                      </li>
                    ))}
                  </ul>
                )}
```

The text must render as one string for the test's `getByText`. If Testing Library splits it, combine the two template parts into one template literal inside `<li>`.

- [ ] **Step 5: Run tests and typecheck**

Run: `bun run test src/__tests__/batch-packing-form.behavior.test.tsx`
Expected: PASS (the older receipt fixtures lack `filmRolls`. The `?.` guard keeps them passing).
Run: `bun run typecheck`
Expected: no errors.

- [ ] **Step 6: Commit**

```bash
git add src/server-functions/manufacturing/packaging/get-batch-packing-context-fn.ts src/components/packaging/batch-packing-form.tsx src/__tests__/batch-packing-form.behavior.test.tsx
git commit -m "feat(packaging): show each saved film roll and its loss on recorded packing"
```

---

### Task 7: Final checks (once, after all tasks)

- [ ] **Step 1: Full test run and typecheck**

Run: `bun run test && bun run typecheck`
Expected: all pass. Integration suites skip without `TEST_DATABASE_URL`. If a test DB is available, also run them with it set.

- [ ] **Step 2: Build**

Run: `bun run build`
Expected: success.

- [ ] **Step 3: Update the graph**

Run: `graphify update .`

- [ ] **Step 4: One review and one browser walkthrough**

Start `bun run dev`. Open a completed mixing batch, then Packing. Walk the agreed example:
- Format with cartons: 40 full + 1 part carton of 10 + 30 loose.
- Bottles taken 1,010 against 1,000 needed. Expect loss 10 and a reason asked.
- Film: Roll 1 30 kg, Finish roll, 5,800 packs from it. Roll 2 20 kg. Expect "From stock 31.000 kg · Loss 1.000 kg" for a 6,000-pack entry.
- Confirm. Check that the recorded packing shows both rolls, and that the Production loss report's packing tab shows the film loss and the bottle loss.

Then run the code-review skill once over the branch.
